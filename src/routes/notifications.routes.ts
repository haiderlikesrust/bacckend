import { Router } from "express";
import { z } from "zod";
import { authRequired } from "../middleware/authRequired.js";
import { validate } from "../middleware/validate.js";
import { getPrisma } from "../lib/prisma.js";
import { AppError, ErrorCodes } from "../lib/errors.js";
import { sendSuccess } from "../utils/response.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { cursorQuerySchema, decodeCursor, encodeCursor } from "../utils/pagination.js";
import { parsedParams, parsedQuery } from "../utils/route.js";

export const notificationsRouter = Router();
notificationsRouter.use(authRequired);

notificationsRouter.get(
  "/notifications",
  validate({ query: cursorQuerySchema }),
  asyncHandler(async (req, res) => {
    const { limit, cursor } = parsedQuery<{ limit: number; cursor?: string }>(req);
    const cur = decodeCursor(cursor);
    const rows = await getPrisma().notification.findMany({
      where: {
        userId: req.userId!,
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
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeCursor(last.id, last.createdAt.toISOString()) : undefined;
    return sendSuccess(res, page, { nextCursor, hasMore });
  })
);

notificationsRouter.put(
  "/notifications/read-all",
  asyncHandler(async (req, res) => {
    await getPrisma().notification.updateMany({
      where: { userId: req.userId!, isRead: false },
      data: { isRead: true },
    });
    return sendSuccess(res, { ok: true });
  })
);

notificationsRouter.put(
  "/notifications/:id/read",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const n = await getPrisma().notification.findFirst({
      where: { id, userId: req.userId! },
    });
    if (!n) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Notification not found", 404);
    const updated = await getPrisma().notification.update({
      where: { id: n.id },
      data: { isRead: true },
    });
    return sendSuccess(res, updated);
  })
);
