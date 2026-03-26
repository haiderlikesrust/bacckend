import { Router } from "express";
import { z } from "zod";
import { CommunityRole } from "@prisma/client";
import { authRequired } from "../middleware/authRequired.js";
import { uploadMemory } from "../middleware/upload.js";
import { validate } from "../middleware/validate.js";
import { getPrisma } from "../lib/prisma.js";
import { AppError, ErrorCodes } from "../lib/errors.js";
import { sendSuccess } from "../utils/response.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { cursorQuerySchema, decodeCursor, encodeCursor } from "../utils/pagination.js";
import { onCommunityActivity } from "../services/gamification.service.js";
import { getRedis } from "../lib/redis.js";
import { processUploadImage } from "../utils/image.js";
import { uploadPublicImage } from "../services/storage.service.js";
import { getIo } from "../socket.js";
import { parsedParams, parsedQuery } from "../utils/route.js";

export const communitiesRouter = Router();
communitiesRouter.use(authRequired);

communitiesRouter.post(
  "/communities",
  uploadMemory.single("avatar"),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      name: z.string().min(2).max(64),
      description: z.string().max(500).optional(),
      isPrivate: z.coerce.boolean().optional(),
    });
    const parsed = schema.safeParse({
      name: req.body.name,
      description: req.body.description,
      isPrivate: req.body.isPrivate,
    });
    if (!parsed.success) throw parsed.error;
    let avatarUrl: string | null = null;
    if (req.file) {
      const img = await processUploadImage(req.file.buffer, req.file.mimetype);
      avatarUrl = await uploadPublicImage(img.buffer, img.mime, "communities");
    }
    const c = await getPrisma().community.create({
      data: {
        name: parsed.data.name,
        description: parsed.data.description ?? null,
        isPrivate: parsed.data.isPrivate ?? false,
        avatarUrl,
        createdById: req.userId!,
        memberCount: 1,
        members: {
          create: { userId: req.userId!, role: CommunityRole.admin },
        },
      },
    });
    return sendSuccess(res, c, undefined, 201);
  })
);

communitiesRouter.get(
  "/communities",
  validate({
    query: cursorQuerySchema.extend({ q: z.string().optional() }),
  }),
  asyncHandler(async (req, res) => {
    const { limit, cursor, q } = parsedQuery<{
      limit: number;
      cursor?: string;
      q?: string;
    }>(req);
    const cur = decodeCursor(cursor);
    const list = await getPrisma().community.findMany({
      where: {
        ...(q ? { name: { contains: q, mode: "insensitive" } } : {}),
        ...(cur
          ? {
              OR: [
                { createdAt: { lt: new Date(cur.t) } },
                { createdAt: new Date(cur.t), id: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const hasMore = list.length > limit;
    const page = hasMore ? list.slice(0, limit) : list;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeCursor(last.id, last.createdAt.toISOString()) : undefined;
    return sendSuccess(res, page, { nextCursor, hasMore });
  })
);

communitiesRouter.get(
  "/communities/:id",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const c = await getPrisma().community.findUnique({ where: { id } });
    if (!c) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Community not found", 404);
    return sendSuccess(res, c);
  })
);

communitiesRouter.post(
  "/communities/:id/join",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const c = await getPrisma().community.findUnique({ where: { id } });
    if (!c) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Community not found", 404);
    if (c.isPrivate) {
      throw new AppError(ErrorCodes.FORBIDDEN, "Invite required for private community", 403);
    }
    try {
      await getPrisma().communityMember.create({
        data: { communityId: id, userId: req.userId! },
      });
      await getPrisma().community.update({
        where: { id },
        data: { memberCount: { increment: 1 } },
      });
    } catch {
      return sendSuccess(res, { joined: true });
    }
    await onCommunityActivity(req.userId!, id);
    return sendSuccess(res, { joined: true });
  })
);

communitiesRouter.delete(
  "/communities/:id/leave",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const del = await getPrisma().communityMember.deleteMany({
      where: { communityId: id, userId: req.userId! },
    });
    if (del.count > 0) {
      await getPrisma().community.update({
        where: { id },
        data: { memberCount: { decrement: 1 } },
      });
    }
    return sendSuccess(res, { left: true });
  })
);

communitiesRouter.get(
  "/communities/:id/members",
  validate({
    params: z.object({ id: z.string().uuid() }),
    query: cursorQuerySchema,
  }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const { limit, cursor } = parsedQuery<{ limit: number; cursor?: string }>(req);
    const cur = decodeCursor(cursor);
    const rows = await getPrisma().communityMember.findMany({
      where: {
        communityId: id,
        ...(cur
          ? {
              OR: [
                { joinedAt: { lt: new Date(cur.t) } },
                { joinedAt: new Date(cur.t), userId: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ joinedAt: "desc" }, { userId: "desc" }],
      take: limit + 1,
      include: {
        user: { select: { id: true, username: true, avatarUrl: true } },
      },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeCursor(last.userId, last.joinedAt.toISOString()) : undefined;
    return sendSuccess(res, page, { nextCursor, hasMore });
  })
);

communitiesRouter.get(
  "/communities/:id/posts",
  validate({
    params: z.object({ id: z.string().uuid() }),
    query: cursorQuerySchema,
  }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const { limit, cursor } = parsedQuery<{ limit: number; cursor?: string }>(req);
    const cur = decodeCursor(cursor);
    const posts = await getPrisma().communityPost.findMany({
      where: {
        communityId: id,
        ...(cur
          ? {
              OR: [
                { createdAt: { lt: new Date(cur.t) } },
                { createdAt: new Date(cur.t), id: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      include: {
        user: { select: { id: true, username: true, avatarUrl: true } },
      },
    });
    const hasMore = posts.length > limit;
    const page = hasMore ? posts.slice(0, limit) : posts;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeCursor(last.id, last.createdAt.toISOString()) : undefined;
    return sendSuccess(res, page, { nextCursor, hasMore });
  })
);

communitiesRouter.post(
  "/communities/:id/posts",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  uploadMemory.single("image"),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const member = await getPrisma().communityMember.findUnique({
      where: { communityId_userId: { communityId: id, userId: req.userId! } },
    });
    if (!member) throw new AppError(ErrorCodes.FORBIDDEN, "Not a member", 403);
    const schema = z.object({ contentText: z.string().max(2000).optional() });
    const parsed = schema.safeParse({ contentText: req.body.contentText });
    if (!parsed.success) throw parsed.error;
    let imageUrl: string | null = null;
    if (req.file) {
      const img = await processUploadImage(req.file.buffer, req.file.mimetype);
      imageUrl = await uploadPublicImage(img.buffer, img.mime, "community-posts");
    }
    const post = await getPrisma().communityPost.create({
      data: {
        communityId: id,
        userId: req.userId!,
        contentText: parsed.data.contentText ?? null,
        imageUrl,
      },
    });
    await onCommunityActivity(req.userId!, id);
    const members = await getPrisma().communityMember.findMany({
      where: { communityId: id },
      select: { userId: true },
    });
    for (const m of members) {
      getIo()?.to(`user:${m.userId}`).emit("community:new_post", {
        communityId: id,
        postId: post.id,
      });
    }
    return sendSuccess(res, post, undefined, 201);
  })
);

communitiesRouter.get(
  "/communities/:id/leaderboard",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const redis = getRedis();
    const key = `lb:community:${id}:consistency`;
    const raw = await redis.zrevrange(key, 0, 49, "WITHSCORES");
    const ranked: { userId: string; score: number }[] = [];
    for (let i = 0; i < raw.length; i += 2) {
      ranked.push({ userId: raw[i]!, score: Number(raw[i + 1]) });
    }
    if (ranked.length === 0) {
      const members = await getPrisma().communityMember.findMany({
        where: { communityId: id },
        select: { userId: true },
      });
      const users = await getPrisma().user.findMany({
        where: { id: { in: members.map((m) => m.userId) } },
        select: { id: true, username: true, avatarUrl: true, totalXp: true },
      });
      return sendSuccess(res, users.map((u, i) => ({ rank: i + 1, ...u, score: 0 })));
    }
    const users = await getPrisma().user.findMany({
      where: { id: { in: ranked.map((r) => r.userId) } },
      select: { id: true, username: true, avatarUrl: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    const out = ranked.map((r, i) => ({
      rank: i + 1,
      score: r.score,
      ...(byId.get(r.userId) ?? { id: r.userId, username: "?", avatarUrl: null }),
    }));
    return sendSuccess(res, out);
  })
);
