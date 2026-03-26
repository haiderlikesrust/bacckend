import { Router } from "express";
import { z } from "zod";
import { PostType } from "@prisma/client";
import { authRequired } from "../middleware/authRequired.js";
import { uploadMemory } from "../middleware/upload.js";
import { validate } from "../middleware/validate.js";
import { getPrisma } from "../lib/prisma.js";
import { AppError, ErrorCodes } from "../lib/errors.js";
import { onPostCreated } from "../services/gamification.service.js";
import { processUploadImage } from "../utils/image.js";
import { uploadPublicImage } from "../services/storage.service.js";
import { sendSuccess } from "../utils/response.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { cursorQuerySchema, decodeCursor, encodeCursor } from "../utils/pagination.js";
import { parsedParams, parsedQuery } from "../utils/route.js";
import { createNotification } from "../services/notification.service.js";
import { NotificationType } from "@prisma/client";
export const postsRouter = Router();
postsRouter.use(authRequired);

postsRouter.post(
  "/posts",
  uploadMemory.single("image"),
  asyncHandler(async (req, res) => {
    const bodySchema = z.object({
      type: z.nativeEnum(PostType),
      contentText: z.string().optional(),
      nutritionLogId: z
        .union([z.string().uuid(), z.literal("")])
        .optional()
        .transform((v) => (v === "" || v === undefined ? undefined : v)),
    });
    const parsed = bodySchema.safeParse({
      type: req.body.type,
      contentText: req.body.contentText,
      nutritionLogId: req.body.nutritionLogId,
    });
    if (!parsed.success) throw parsed.error;
    let imageUrl: string | null = null;
    if (req.file) {
      const img = await processUploadImage(req.file.buffer, req.file.mimetype);
      imageUrl = await uploadPublicImage(img.buffer, img.mime, "posts");
    }
    const post = await getPrisma().post.create({
      data: {
        userId: req.userId!,
        type: parsed.data.type,
        contentText: parsed.data.contentText ?? null,
        imageUrl,
        nutritionLogId: parsed.data.nutritionLogId ?? null,
      },
    });
    await onPostCreated(req.userId!, post.id);
    return sendSuccess(res, post, undefined, 201);
  })
);

postsRouter.get(
  "/posts/:id",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const post = await getPrisma().post.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, username: true, avatarUrl: true } },
      },
    });
    if (!post) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Post not found", 404);
    return sendSuccess(res, post);
  })
);

postsRouter.delete(
  "/posts/:id",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const post = await getPrisma().post.findUnique({ where: { id } });
    if (!post) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Post not found", 404);
    if (post.userId !== req.userId) {
      throw new AppError(ErrorCodes.FORBIDDEN, "Not your post", 403);
    }
    await getPrisma().post.delete({ where: { id: post.id } });
    return sendSuccess(res, { deleted: true });
  })
);

postsRouter.post(
  "/posts/:id/like",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const postId = parsedParams<{ id: string }>(req).id;
    const post = await getPrisma().post.findUnique({ where: { id: postId } });
    if (!post) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Post not found", 404);
    try {
      await getPrisma().like.create({
        data: { postId, userId: req.userId! },
      });
      await getPrisma().post.update({
        where: { id: postId },
        data: { likesCount: { increment: 1 } },
      });
    } catch {
      return sendSuccess(res, { liked: true });
    }
    if (post.userId !== req.userId) {
      await createNotification({
        userId: post.userId,
        type: NotificationType.like,
        title: "New like",
        body: "Someone liked your post",
        payload: { postId },
      });
    }
    return sendSuccess(res, { liked: true });
  })
);

postsRouter.delete(
  "/posts/:id/like",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const postId = parsedParams<{ id: string }>(req).id;
    const del = await getPrisma().like.deleteMany({
      where: { postId, userId: req.userId! },
    });
    if (del.count > 0) {
      await getPrisma().post.update({
        where: { id: postId },
        data: { likesCount: { decrement: 1 } },
      });
    }
    return sendSuccess(res, { liked: false });
  })
);

postsRouter.get(
  "/posts/:id/comments",
  validate({
    params: z.object({ id: z.string().uuid() }),
    query: cursorQuerySchema,
  }),
  asyncHandler(async (req, res) => {
    const postId = parsedParams<{ id: string }>(req).id;
    const { limit, cursor } = parsedQuery<{ limit: number; cursor?: string }>(req);
    const cur = decodeCursor(cursor);
    const comments = await getPrisma().comment.findMany({
      where: {
        postId,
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
      include: { user: { select: { id: true, username: true, avatarUrl: true } } },
    });
    const hasMore = comments.length > limit;
    const page = hasMore ? comments.slice(0, limit) : comments;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeCursor(last.id, last.createdAt.toISOString()) : undefined;
    return sendSuccess(res, page, { nextCursor, hasMore });
  })
);

postsRouter.post(
  "/posts/:id/comments",
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({ body: z.string().min(1).max(2000) }),
  }),
  asyncHandler(async (req, res) => {
    const postId = parsedParams<{ id: string }>(req).id;
    const post = await getPrisma().post.findUnique({ where: { id: postId } });
    if (!post) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Post not found", 404);
    const c = await getPrisma().comment.create({
      data: {
        postId,
        userId: req.userId!,
        body: req.body.body,
      },
    });
    await getPrisma().post.update({
      where: { id: postId },
      data: { commentsCount: { increment: 1 } },
    });
    if (post.userId !== req.userId) {
      await createNotification({
        userId: post.userId,
        type: NotificationType.comment,
        title: "New comment",
        body: req.body.body.slice(0, 120),
        payload: { postId, commentId: c.id },
      });
    }
    return sendSuccess(res, c, undefined, 201);
  })
);

postsRouter.delete(
  "/comments/:id",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const c = await getPrisma().comment.findUnique({ where: { id } });
    if (!c) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Comment not found", 404);
    if (c.userId !== req.userId) {
      throw new AppError(ErrorCodes.FORBIDDEN, "Not your comment", 403);
    }
    await getPrisma().comment.delete({ where: { id: c.id } });
    await getPrisma().post.update({
      where: { id: c.postId },
      data: { commentsCount: { decrement: 1 } },
    });
    return sendSuccess(res, { deleted: true });
  })
);
