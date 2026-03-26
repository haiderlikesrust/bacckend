import { Router } from "express";
import { z } from "zod";
import { authRequired } from "../middleware/authRequired.js";
import { uploadMemory } from "../middleware/upload.js";
import { validate } from "../middleware/validate.js";
import { getPrisma } from "../lib/prisma.js";
import { AppError, ErrorCodes } from "../lib/errors.js";
import { sanitizeUser } from "../services/auth.service.js";
import { processUploadImage } from "../utils/image.js";
import { uploadPublicImage } from "../services/storage.service.js";
import { sendSuccess } from "../utils/response.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { cursorQuerySchema, decodeCursor, encodeCursor } from "../utils/pagination.js";
import { parsedParams, parsedQuery } from "../utils/route.js";
import { createNotification } from "../services/notification.service.js";
import { NotificationType } from "@prisma/client";

export const usersRouter = Router();

usersRouter.use(authRequired);

usersRouter.get(
  "/users/me",
  asyncHandler(async (req, res) => {
    const u = await getPrisma().user.findUniqueOrThrow({ where: { id: req.userId! } });
    return sendSuccess(res, sanitizeUser(u));
  })
);

usersRouter.put(
  "/users/me",
  uploadMemory.single("avatar"),
  asyncHandler(async (req, res) => {
    const schema = z.object({
      bio: z.string().max(500).optional(),
      username: z.string().min(2).max(32).optional(),
    });
    const parsed = schema.safeParse({
      bio: req.body.bio,
      username: req.body.username,
    });
    if (!parsed.success) throw parsed.error;
    let avatarUrl: string | undefined;
    if (req.file) {
      const img = await processUploadImage(req.file.buffer, req.file.mimetype);
      avatarUrl = await uploadPublicImage(img.buffer, img.mime, "avatars");
    }
    const u = await getPrisma().user.update({
      where: { id: req.userId! },
      data: {
        ...(parsed.data.bio !== undefined ? { bio: parsed.data.bio } : {}),
        ...(parsed.data.username !== undefined ? { username: parsed.data.username } : {}),
        ...(avatarUrl ? { avatarUrl } : {}),
      },
    });
    return sendSuccess(res, sanitizeUser(u));
  })
);

usersRouter.post(
  "/users/:id/follow",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const followeeId = parsedParams<{ id: string }>(req).id;
    if (followeeId === req.userId) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, "Cannot follow yourself", 400);
    }
    const target = await getPrisma().user.findFirst({
      where: { id: followeeId, isActive: true },
    });
    if (!target) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "User not found", 404);
    try {
      await getPrisma().follow.create({
        data: { followerId: req.userId!, followeeId },
      });
    } catch {
      return sendSuccess(res, { following: true });
    }
    await createNotification({
      userId: followeeId,
      type: NotificationType.follow,
      title: "New follower",
      body: "Someone started following you",
      payload: { followerId: req.userId },
    });
    return sendSuccess(res, { following: true });
  })
);

usersRouter.delete(
  "/users/:id/follow",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    await getPrisma().follow.deleteMany({
      where: { followerId: req.userId!, followeeId: parsedParams<{ id: string }>(req).id },
    });
    return sendSuccess(res, { following: false });
  })
);

usersRouter.get(
  "/users/:id/followers",
  validate({
    params: z.object({ id: z.string().uuid() }),
    query: cursorQuerySchema,
  }),
  asyncHandler(async (req, res) => {
    const followeeId = parsedParams<{ id: string }>(req).id;
    const { limit, cursor } = parsedQuery<{ limit: number; cursor?: string }>(req);
    const cur = decodeCursor(cursor);
    const links = await getPrisma().follow.findMany({
      where: {
        followeeId,
        ...(cur
          ? {
              OR: [
                { createdAt: { lt: new Date(cur.t) } },
                { createdAt: new Date(cur.t), followerId: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { followerId: "desc" }],
      take: limit + 1,
      select: { followerId: true, createdAt: true },
    });
    const hasMore = links.length > limit;
    const slice = hasMore ? links.slice(0, limit) : links;
    const ids = slice.map((l) => l.followerId);
    const users = await getPrisma().user.findMany({
      where: { id: { in: ids } },
      select: { id: true, username: true, avatarUrl: true },
    });
    const map = new Map(users.map((u) => [u.id, u]));
    const pageUsers = slice
      .map((l) => map.get(l.followerId))
      .filter((u): u is NonNullable<typeof u> => u != null);
    const last = slice[slice.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeCursor(last.followerId, last.createdAt.toISOString())
        : undefined;
    return sendSuccess(res, pageUsers, { nextCursor, hasMore });
  })
);

usersRouter.get(
  "/users/:id/following",
  validate({
    params: z.object({ id: z.string().uuid() }),
    query: cursorQuerySchema,
  }),
  asyncHandler(async (req, res) => {
    const followerProfileId = parsedParams<{ id: string }>(req).id;
    const { limit, cursor } = parsedQuery<{ limit: number; cursor?: string }>(req);
    const cur = decodeCursor(cursor);
    const links = await getPrisma().follow.findMany({
      where: {
        followerId: followerProfileId,
        ...(cur
          ? {
              OR: [
                { createdAt: { lt: new Date(cur.t) } },
                { createdAt: new Date(cur.t), followeeId: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { followeeId: "desc" }],
      take: limit + 1,
      select: { followeeId: true, createdAt: true },
    });
    const hasMore = links.length > limit;
    const slice = hasMore ? links.slice(0, limit) : links;
    const ids = slice.map((l) => l.followeeId);
    const users = await getPrisma().user.findMany({
      where: { id: { in: ids } },
      select: { id: true, username: true, avatarUrl: true },
    });
    const map = new Map(users.map((u) => [u.id, u]));
    const pageUsers = slice
      .map((l) => map.get(l.followeeId))
      .filter((u): u is NonNullable<typeof u> => u != null);
    const last = slice[slice.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeCursor(last.followeeId, last.createdAt.toISOString())
        : undefined;
    return sendSuccess(res, pageUsers, { nextCursor, hasMore });
  })
);

usersRouter.get(
  "/users/:id/posts",
  validate({
    params: z.object({ id: z.string().uuid() }),
    query: cursorQuerySchema,
  }),
  asyncHandler(async (req, res) => {
    const profileUserId = parsedParams<{ id: string }>(req).id;
    const { limit, cursor } = parsedQuery<{ limit: number; cursor?: string }>(req);
    const cur = decodeCursor(cursor);
    const posts = await getPrisma().post.findMany({
      where: {
        userId: profileUserId,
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
    const hasMore = posts.length > limit;
    const page = hasMore ? posts.slice(0, limit) : posts;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeCursor(last.id, last.createdAt.toISOString()) : undefined;
    return sendSuccess(res, page, { nextCursor, hasMore });
  })
);

usersRouter.get(
  "/users/me/badges",
  asyncHandler(async (req, res) => {
    const rows = await getPrisma().userBadge.findMany({
      where: { userId: req.userId! },
      include: { badge: true },
    });
    return sendSuccess(res, rows);
  })
);

usersRouter.get(
  "/users/me/xp",
  validate({ query: cursorQuerySchema }),
  asyncHandler(async (req, res) => {
    const { limit, cursor } = parsedQuery<{ limit: number; cursor?: string }>(req);
    const cur = decodeCursor(cursor);
    const events = await getPrisma().xpEvent.findMany({
      where: {
        userId: req.userId!,
        amount: { gt: 0 },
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
    const hasMore = events.length > limit;
    const page = hasMore ? events.slice(0, limit) : events;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeCursor(last.id, last.createdAt.toISOString()) : undefined;
    return sendSuccess(res, page, { nextCursor, hasMore });
  })
);
