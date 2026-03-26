import { Queue, Worker } from "bullmq";
import { bullmqConnection } from "../queues/connection.js";
import { loadEnv } from "../config/env.js";
import { getPrisma } from "../lib/prisma.js";
import { onPvpWin } from "../services/gamification.service.js";
import { createNotification } from "../services/notification.service.js";
import { NotificationType } from "@prisma/client";
import { createFcmWorker } from "../queues/fcm.queue.js";

const QUEUE = "macrofy-maintenance";

async function evaluateChallenges() {
  const prisma = getPrisma();
  const now = new Date();
  const due = await prisma.pvpChallenge.findMany({
    where: { status: "active", endDate: { lt: now } },
  });
  for (const c of due) {
    const progress = await prisma.pvpProgress.findMany({
      where: { challengeId: c.id },
      orderBy: { recordedAt: "desc" },
    });
    const byUser = new Map<string, number>();
    for (const p of progress) {
      if (!byUser.has(p.userId)) byUser.set(p.userId, p.currentValue);
    }
    const cv = byUser.get(c.challengerId) ?? 0;
    const ov = byUser.get(c.opponentId) ?? 0;
    let winnerId: string | null = null;
    if (c.type === "weight_loss") {
      if (cv < ov) winnerId = c.challengerId;
      else if (ov < cv) winnerId = c.opponentId;
    } else {
      if (cv > ov) winnerId = c.challengerId;
      else if (ov > cv) winnerId = c.opponentId;
    }
    await prisma.pvpChallenge.update({
      where: { id: c.id },
      data: { status: "completed", winnerId },
    });
    if (winnerId) {
      await onPvpWin(winnerId, c.id);
      const loserId = winnerId === c.challengerId ? c.opponentId : c.challengerId;
      await createNotification({
        userId: loserId,
        type: NotificationType.challenge_update,
        title: "Challenge ended",
        body: "You did not win this challenge",
        payload: { challengeId: c.id },
      });
      await createNotification({
        userId: winnerId,
        type: NotificationType.challenge_update,
        title: "Challenge won",
        body: "You won the challenge!",
        payload: { challengeId: c.id },
      });
    } else {
      await createNotification({
        userId: c.challengerId,
        type: NotificationType.challenge_update,
        title: "Challenge ended",
        body: "Challenge completed (tie)",
        payload: { challengeId: c.id },
      });
      await createNotification({
        userId: c.opponentId,
        type: NotificationType.challenge_update,
        title: "Challenge ended",
        body: "Challenge completed (tie)",
        payload: { challengeId: c.id },
      });
    }
  }
}

async function streakChecker() {
  const prisma = getPrisma();
  const now = new Date();
  const yStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  const yEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const yPrevStart = new Date(yStart.getTime() - 86400000);
  const users = await prisma.user.findMany({
    where: { isActive: true },
    select: { id: true, streakCount: true, longestStreak: true },
  });
  for (const u of users) {
    const loggedY = await prisma.nutritionLog.count({
      where: { userId: u.id, loggedAt: { gte: yStart, lt: yEnd } },
    });
    if (loggedY === 0) {
      await prisma.user.update({ where: { id: u.id }, data: { streakCount: 0 } });
      continue;
    }
    const loggedPrev = await prisma.nutritionLog.count({
      where: { userId: u.id, loggedAt: { gte: yPrevStart, lt: yStart } },
    });
    const newStreak = loggedPrev > 0 ? u.streakCount + 1 : 1;
    const longest = Math.max(u.longestStreak, newStreak);
    await prisma.user.update({
      where: { id: u.id },
      data: { streakCount: newStreak, longestStreak: longest },
    });
  }
}

async function leaderboardRefresh() {
  const prisma = getPrisma();
  const { getRedis } = await import("../lib/redis.js");
  const redis = getRedis();
  const users = await prisma.user.findMany({
    where: { isActive: true },
    select: { id: true, totalXp: true },
  });
  let pipe = redis.pipeline();
  pipe.del("lb:global:xp");
  for (const u of users) {
    pipe.zadd("lb:global:xp", u.totalXp, u.id);
  }
  await pipe.exec();
  const weekAgo = new Date(Date.now() - 7 * 86400000);
  const recentXp = await prisma.xpEvent.groupBy({
    by: ["userId"],
    where: { createdAt: { gte: weekAgo }, amount: { gt: 0 } },
    _sum: { amount: true },
  });
  pipe = redis.pipeline();
  pipe.del("lb:global:xp:week");
  for (const row of recentXp) {
    pipe.zadd("lb:global:xp:week", row._sum.amount ?? 0, row.userId);
  }
  await pipe.exec();
  const communities = await prisma.community.findMany({ select: { id: true } });
  const startWeek = new Date();
  startWeek.setUTCDate(startWeek.getUTCDate() - startWeek.getUTCDay());
  const wStart = new Date(
    Date.UTC(startWeek.getUTCFullYear(), startWeek.getUTCMonth(), startWeek.getUTCDate())
  );
  for (const com of communities) {
    const members = await prisma.communityMember.findMany({
      where: { communityId: com.id },
      select: { userId: true },
    });
    const memberIds = members.map((m) => m.userId);
    pipe = redis.pipeline();
    pipe.del(`lb:community:${com.id}:xp`);
    for (const uid of memberIds) {
      const u = await prisma.user.findUnique({ where: { id: uid } });
      if (u) pipe.zadd(`lb:community:${com.id}:xp`, u.totalXp, uid);
    }
    await pipe.exec();
    pipe = redis.pipeline();
    pipe.del(`lb:community:${com.id}:consistency`);
    for (const uid of memberIds) {
      const goals = await prisma.nutritionGoal.findUnique({ where: { userId: uid } });
      const target = goals?.calorieTarget ?? 2000;
      if (target <= 0) continue;
      let score = 0;
      for (let d = 0; d < 7; d++) {
        const day = new Date(wStart.getTime() + d * 86400000);
        const next = new Date(day.getTime() + 86400000);
        const agg = await prisma.nutritionLog.aggregate({
          where: { userId: uid, loggedAt: { gte: day, lt: next } },
          _sum: { calories: true },
        });
        const cal = agg._sum.calories ?? 0;
        if (cal > 0 && Math.abs(cal - target) / target <= 0.1) score += 1;
      }
      pipe.zadd(`lb:community:${com.id}:consistency`, score, uid);
    }
    await pipe.exec();
  }
}

async function notificationCleanup() {
  const prisma = getPrisma();
  const cutoff = new Date(Date.now() - 30 * 86400000 * 1000);
  await prisma.notification.deleteMany({
    where: { isRead: true, createdAt: { lt: cutoff } },
  });
}

async function bootstrapSchedules() {
  loadEnv();
  const q = new Queue(QUEUE, { connection: bullmqConnection() });
  await q.add("challenge_evaluator", {}, { repeat: { every: 3600000 }, jobId: "challenge_evaluator" });
  await q.add("streak_checker", {}, { repeat: { pattern: "1 0 * * *" }, jobId: "streak_checker" });
  await q.add("leaderboard_refresh", {}, { repeat: { every: 900000 }, jobId: "leaderboard_refresh" });
  await q.add("notification_cleanup", {}, { repeat: { pattern: "0 5 * * 0" }, jobId: "notification_cleanup" });
  await q.close();
}

const worker = new Worker(
  QUEUE,
  async (job) => {
    switch (job.name) {
      case "challenge_evaluator":
        await evaluateChallenges();
        break;
      case "streak_checker":
        await streakChecker();
        break;
      case "leaderboard_refresh":
        await leaderboardRefresh();
        break;
      case "notification_cleanup":
        await notificationCleanup();
        break;
      default:
        break;
    }
  },
  { connection: bullmqConnection() }
);

void bootstrapSchedules().then(() => console.log("Repeatable jobs registered"));

worker.on("completed", (job) => {
  console.log(`job ${job.name} done`);
});
worker.on("failed", (job, err) => {
  console.error(`job ${job?.name} failed`, err);
});

createFcmWorker();
console.log("Macrofy worker running (maintenance + FCM)");
