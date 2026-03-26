import { Router } from "express";
import { z } from "zod";
import { authRequired } from "../middleware/authRequired.js";
import { validate } from "../middleware/validate.js";
import { getRedis } from "../lib/redis.js";
import { getPrisma } from "../lib/prisma.js";
import { sendSuccess } from "../utils/response.js";
import { parsedParams, parsedQuery } from "../utils/route.js";
import { asyncHandler } from "../utils/asyncHandler.js";

export const leaderboardRouter = Router();
leaderboardRouter.use(authRequired);

leaderboardRouter.get(
  "/leaderboard/global",
  validate({
    query: z.object({ scope: z.enum(["weekly", "all"]).default("all") }),
  }),
  asyncHandler(async (req, res) => {
    const { scope } = parsedQuery<{ scope: "weekly" | "all" }>(req);
    const redis = getRedis();
    const key = scope === "weekly" ? "lb:global:xp:week" : "lb:global:xp";
    const raw = await redis.zrevrange(key, 0, 99, "WITHSCORES");
    const pairs: { userId: string; score: number }[] = [];
    for (let i = 0; i < raw.length; i += 2) {
      pairs.push({ userId: raw[i]!, score: Number(raw[i + 1]) });
    }
    if (pairs.length === 0) {
      const users = await getPrisma().user.findMany({
        where: { isActive: true },
        orderBy: { totalXp: "desc" },
        take: 100,
        select: { id: true, username: true, avatarUrl: true, totalXp: true, tier: true },
      });
      return sendSuccess(
        res,
        users.map((u, idx) => ({ rank: idx + 1, xp: u.totalXp, ...u }))
      );
    }
    const users = await getPrisma().user.findMany({
      where: { id: { in: pairs.map((p) => p.userId) } },
      select: { id: true, username: true, avatarUrl: true, totalXp: true, tier: true },
    });
    const map = new Map(users.map((u) => [u.id, u]));
    const out = pairs.map((p, idx) => {
      const u = map.get(p.userId);
      return {
        rank: idx + 1,
        xp: p.score,
        ...(u ?? { id: p.userId, username: "?", avatarUrl: null, totalXp: 0, tier: "bronze" }),
      };
    });
    return sendSuccess(res, out);
  })
);

leaderboardRouter.get(
  "/leaderboard/friends",
  asyncHandler(async (req, res) => {
    const following = await getPrisma().follow.findMany({
      where: { followerId: req.userId! },
      select: { followeeId: true },
    });
    const ids = [...following.map((f) => f.followeeId), req.userId!];
    const redis = getRedis();
    const pipe = redis.pipeline();
    for (const id of ids) {
      pipe.zscore("lb:global:xp", id);
    }
    const scores = await pipe.exec();
    const ranked = ids
      .map((id, i) => ({
        userId: id,
        xp: Number((scores?.[i]?.[1] as string) ?? 0),
      }))
      .sort((a, b) => b.xp - a.xp);
    const users = await getPrisma().user.findMany({
      where: { id: { in: ids } },
      select: { id: true, username: true, avatarUrl: true, totalXp: true, tier: true },
    });
    const map = new Map(users.map((u) => [u.id, u]));
    const out = ranked.map((r, idx) => ({
      rank: idx + 1,
      xp: r.xp || map.get(r.userId)?.totalXp || 0,
      ...(map.get(r.userId) ?? { id: r.userId, username: "?", avatarUrl: null, tier: "bronze" }),
    }));
    return sendSuccess(res, out);
  })
);

leaderboardRouter.get(
  "/leaderboard/community/:id",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id: communityId } = parsedParams<{ id: string }>(req);
    const redis = getRedis();
    const key = `lb:community:${communityId}:xp`;
    const raw = await redis.zrevrange(key, 0, 99, "WITHSCORES");
    const pairs: { userId: string; score: number }[] = [];
    for (let i = 0; i < raw.length; i += 2) {
      pairs.push({ userId: raw[i]!, score: Number(raw[i + 1]) });
    }
    if (pairs.length === 0) {
      const members = await getPrisma().communityMember.findMany({
        where: { communityId },
        select: { userId: true },
      });
      const users = await getPrisma().user.findMany({
        where: { id: { in: members.map((m) => m.userId) } },
        orderBy: { totalXp: "desc" },
        select: { id: true, username: true, avatarUrl: true, totalXp: true, tier: true },
      });
      return sendSuccess(
        res,
        users.map((u, idx) => ({ rank: idx + 1, xp: u.totalXp, ...u }))
      );
    }
    const users = await getPrisma().user.findMany({
      where: { id: { in: pairs.map((p) => p.userId) } },
      select: { id: true, username: true, avatarUrl: true, totalXp: true, tier: true },
    });
    const map = new Map(users.map((u) => [u.id, u]));
    const out = pairs.map((p, idx) => ({
      rank: idx + 1,
      xp: p.score,
      ...(map.get(p.userId) ?? { id: p.userId, username: "?", avatarUrl: null, totalXp: 0, tier: "bronze" }),
    }));
    return sendSuccess(res, out);
  })
);
