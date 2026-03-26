import type { Prisma, Tier } from "@prisma/client";
import { NotificationType } from "@prisma/client";
import { getPrisma } from "../lib/prisma.js";
import { enqueueFcmForUser } from "../queues/fcm.queue.js";
import { getIo } from "../socket.js";

const TIER_THRESHOLDS: { min: number; tier: Tier }[] = [
  { min: 10000, tier: "diamond" },
  { min: 4000, tier: "platinum" },
  { min: 1500, tier: "gold" },
  { min: 500, tier: "silver" },
  { min: 0, tier: "bronze" },
];

export function tierForXp(totalXp: number): Tier {
  for (const row of TIER_THRESHOLDS) {
    if (totalXp >= row.min) return row.tier;
  }
  return "bronze";
}

export async function awardXp(
  tx: Prisma.TransactionClient,
  userId: string,
  amount: number,
  reason: string,
  ref?: { refType: string; refId: string }
) {
  if (amount === 0) return;
  const user = await tx.user.update({
    where: { id: userId },
    data: { totalXp: { increment: amount } },
  });
  const tier = tierForXp(user.totalXp);
  await tx.user.update({
    where: { id: userId },
    data: { tier },
  });
  await tx.xpEvent.create({
    data: {
      userId,
      amount,
      reason,
      refType: ref?.refType,
      refId: ref?.refId,
    },
  });
}

async function grantBadgeIfNeeded(
  tx: Prisma.TransactionClient,
  userId: string,
  badgeName: string
) {
  const badge = await tx.badge.findUnique({ where: { name: badgeName } });
  if (!badge) return;
  const existing = await tx.userBadge.findUnique({
    where: { userId_badgeId: { userId, badgeId: badge.id } },
  });
  if (existing) return;
  await tx.userBadge.create({
    data: { userId, badgeId: badge.id },
  });
  await awardXp(tx, userId, badge.xpReward, `badge:${badge.name}`, {
    refType: "badge",
    refId: badge.id,
  });
  const notif = await tx.notification.create({
    data: {
      userId,
      type: NotificationType.achievement,
      title: "New badge",
      body: `You earned: ${badge.name}`,
      payload: { badgeId: badge.id },
    },
  });
  getIo()?.to(`user:${userId}`).emit("notification:new", { notificationId: notif.id });
  void enqueueFcmForUser(userId, notif.title, notif.body, { notificationId: notif.id });
}

function utcDayStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function streakMultiplier(streak: number): number {
  if (streak >= 30) return 3;
  if (streak >= 14) return 2;
  if (streak >= 7) return 1.5;
  return 1;
}

export async function onMealLogged(userId: string, logId: string, loggedAt: Date) {
  const prisma = getPrisma();
  await prisma.$transaction(async (tx) => {
    const count = await tx.nutritionLog.count({ where: { userId } });
    await awardXp(tx, userId, 5, "meal_log", { refType: "nutrition_log", refId: logId });
    if (count === 1) {
      await grantBadgeIfNeeded(tx, userId, "First Bite");
    }
    const userAfter = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (userAfter.streakCount >= 7) {
      await grantBadgeIfNeeded(tx, userId, "On Fire");
    }

    const dayStart = utcDayStart(loggedAt);
    const dayEnd = new Date(dayStart.getTime() + 86400000);
    const dayRef = dayStart.toISOString();

    const goals = await tx.nutritionGoal.findUnique({ where: { userId } });
    if (goals) {
      const logs = await tx.nutritionLog.findMany({
        where: { userId, loggedAt: { gte: dayStart, lt: dayEnd } },
      });
      const totals = logs.reduce(
        (a, l) => ({
          cal: a.cal + l.calories,
          p: a.p + l.proteinG,
          c: a.c + l.carbsG,
          f: a.f + l.fatG,
        }),
        { cal: 0, p: 0, c: 0, f: 0 }
      );
      const calOk = totals.cal >= goals.calorieTarget * 0.95 && totals.cal <= goals.calorieTarget * 1.05;
      const pOk = totals.p >= goals.proteinTarget * 0.95;
      const cOk = totals.c >= goals.carbTarget * 0.9 && totals.c <= goals.carbTarget * 1.1;
      const fOk = totals.f >= goals.fatTarget * 0.9 && totals.f <= goals.fatTarget * 1.1;

      const dailyDone = await tx.xpEvent.findFirst({
        where: { userId, reason: "daily_goal_complete", refId: dayRef },
      });
      if (!dailyDone && calOk && pOk && cOk && fOk) {
        await grantBadgeIfNeeded(tx, userId, "Clean Plate");
        await awardXp(tx, userId, 20, "daily_goal_complete", { refType: "day", refId: dayRef });
      }

      const proteinTick = await tx.xpEvent.findFirst({
        where: { userId, reason: "protein_streak_tick", refId: dayRef },
      });
      if (!pOk) {
        await tx.user.update({ where: { id: userId }, data: { proteinStreakDays: 0 } });
      } else if (!proteinTick) {
        const yesterday = new Date(dayStart.getTime() - 86400000);
        const yRef = yesterday.toISOString();
        const yTick = await tx.xpEvent.findFirst({
          where: { userId, reason: "protein_streak_tick", refId: yRef },
        });
        await tx.xpEvent.create({
          data: {
            userId,
            amount: 0,
            reason: "protein_streak_tick",
            refType: "day",
            refId: dayRef,
          },
        });
        if (yTick) {
          await tx.user.update({
            where: { id: userId },
            data: { proteinStreakDays: { increment: 1 } },
          });
        } else {
          await tx.user.update({ where: { id: userId }, data: { proteinStreakDays: 1 } });
        }
        const u = await tx.user.findUniqueOrThrow({ where: { id: userId } });
        if (u.proteinStreakDays >= 5) {
          await grantBadgeIfNeeded(tx, userId, "Protein King");
        }
      }
    }

    const streakBonusToday = await tx.xpEvent.findFirst({
      where: {
        userId,
        reason: "streak_bonus",
        createdAt: { gte: dayStart, lt: dayEnd },
      },
    });
    if (!streakBonusToday) {
      const u2 = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      const mult = streakMultiplier(u2.streakCount);
      const streakXp = Math.floor(10 * mult);
      if (streakXp > 0) {
        await awardXp(tx, userId, streakXp, "streak_bonus", { refType: "day", refId: dayRef });
      }
    }
  });
}

export async function onPostCreated(userId: string, postId: string) {
  const prisma = getPrisma();
  await prisma.$transaction(async (tx) => {
    await awardXp(tx, userId, 5, "post_created", { refType: "post", refId: postId });
    await tx.user.update({
      where: { id: userId },
      data: { postCountForBadges: { increment: 1 } },
    });
    const u = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (u.postCountForBadges >= 10) {
      await grantBadgeIfNeeded(tx, userId, "Social Butterfly");
    }
  });
}

export async function onPvpWin(winnerId: string, challengeId: string) {
  const prisma = getPrisma();
  await prisma.$transaction(async (tx) => {
    await awardXp(tx, winnerId, 100, "pvp_win", { refType: "pvp_challenge", refId: challengeId });
    await tx.user.update({
      where: { id: winnerId },
      data: { pvpWinsCount: { increment: 1 } },
    });
    const u = await tx.user.findUniqueOrThrow({ where: { id: winnerId } });
    if (u.pvpWinsCount >= 1) {
      await grantBadgeIfNeeded(tx, winnerId, "Champion");
    }
  });
}

export async function onCommunityActivity(userId: string, communityId: string) {
  const prisma = getPrisma();
  const today = utcDayStart(new Date());
  await prisma.$transaction(async (tx) => {
    const row = await tx.userCommunityActivity.findUnique({
      where: { userId_communityId: { userId, communityId } },
    });
    if (!row) {
      await tx.userCommunityActivity.create({
        data: {
          userId,
          communityId,
          activeStreak: 1,
          lastActiveDate: today,
        },
      });
      return;
    }
    const last = row.lastActiveDate ? utcDayStart(row.lastActiveDate) : null;
    let streak = row.activeStreak;
    if (!last) streak = 1;
    else {
      if (last.getTime() === today.getTime()) {
        return;
      }
      const prev = new Date(today.getTime() - 86400000);
      if (last.getTime() === prev.getTime()) {
        streak += 1;
      } else {
        streak = 1;
      }
    }
    await tx.userCommunityActivity.update({
      where: { userId_communityId: { userId, communityId } },
      data: { activeStreak: streak, lastActiveDate: today },
    });
    if (streak >= 30) {
      await grantBadgeIfNeeded(tx, userId, "Community Pillar");
    }
  });
}
