import { getPrisma } from "../lib/prisma.js";
import { getIo } from "../socket.js";

function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export async function syncPvpProgressFromNutrition(userId: string, loggedAt: Date) {
  const prisma = getPrisma();
  const challenges = await prisma.pvpChallenge.findMany({
    where: {
      status: "active",
      OR: [{ challengerId: userId }, { opponentId: userId }],
      startDate: { lte: loggedAt },
      endDate: { gte: loggedAt },
    },
  });
  for (const c of challenges) {
    const start = c.startDate ?? c.createdAt;
    const end = c.endDate ?? new Date();
    let value = 0;
    if (c.type === "calorie_goal") {
      const agg = await prisma.nutritionLog.aggregate({
        where: {
          userId,
          loggedAt: { gte: start, lte: end },
        },
        _sum: { calories: true },
      });
      value = agg._sum.calories ?? 0;
    } else if (c.type === "protein_goal") {
      const agg = await prisma.nutritionLog.aggregate({
        where: {
          userId,
          loggedAt: { gte: start, lte: end },
        },
        _sum: { proteinG: true },
      });
      value = agg._sum.proteinG ?? 0;
    } else if (c.type === "streak") {
      const logs = await prisma.nutritionLog.findMany({
        where: {
          userId,
          loggedAt: { gte: start, lte: end },
        },
        select: { loggedAt: true },
      });
      const days = new Set(logs.map((l) => utcDay(l.loggedAt)));
      value = days.size;
    } else {
      continue;
    }
    await prisma.pvpProgress.create({
      data: {
        challengeId: c.id,
        userId,
        currentValue: value,
      },
    });
    const other =
      c.challengerId === userId ? c.opponentId : c.challengerId;
    getIo()?.to(`user:${userId}`).emit("pvp:progress_update", {
      challengeId: c.id,
      userId,
      currentValue: value,
    });
    getIo()?.to(`user:${other}`).emit("pvp:progress_update", {
      challengeId: c.id,
      userId,
      currentValue: value,
    });
    getIo()?.to(`challenge:${c.id}`).emit("pvp:progress_update", {
      challengeId: c.id,
      userId,
      currentValue: value,
    });
  }
}
