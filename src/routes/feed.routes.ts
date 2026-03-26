import { Router } from "express";
import { authRequired } from "../middleware/authRequired.js";
import { validate } from "../middleware/validate.js";
import { cursorQuerySchema, decodeCursor, encodeCursor } from "../utils/pagination.js";
import { parsedQuery } from "../utils/route.js";
import { getPrisma } from "../lib/prisma.js";
import { sendSuccess } from "../utils/response.js";
import { asyncHandler } from "../utils/asyncHandler.js";

export const feedRouter = Router();
feedRouter.use(authRequired);

feedRouter.get(
  "/feed",
  validate({ query: cursorQuerySchema }),
  asyncHandler(async (req, res) => {
    const { limit, cursor } = parsedQuery<{ limit: number; cursor?: string }>(req);
    const cur = decodeCursor(cursor);
    const following = await getPrisma().follow.findMany({
      where: { followerId: req.userId! },
      select: { followeeId: true },
    });
    const ids = following.map((f) => f.followeeId);
    ids.push(req.userId!);
    const posts = await getPrisma().post.findMany({
      where: {
        userId: { in: ids },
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
        user: {
          select: { id: true, username: true, avatarUrl: true },
        },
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
