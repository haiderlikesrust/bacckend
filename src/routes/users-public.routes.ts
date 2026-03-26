import { Router } from "express";
import { z } from "zod";
import { validate } from "../middleware/validate.js";
import { getPrisma } from "../lib/prisma.js";
import { AppError, ErrorCodes } from "../lib/errors.js";
import { sendSuccess } from "../utils/response.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { parsedParams } from "../utils/route.js";

export const usersPublicRouter = Router();

usersPublicRouter.get(
  "/users/:username",
  validate({ params: z.object({ username: z.string().min(1) }) }),
  asyncHandler(async (req, res) => {
    const { username } = parsedParams<{ username: string }>(req);
    const u = await getPrisma().user.findFirst({
      where: { username, isActive: true },
      select: {
        id: true,
        username: true,
        avatarUrl: true,
        bio: true,
        streakCount: true,
        totalXp: true,
        tier: true,
        createdAt: true,
      },
    });
    if (!u) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "User not found", 404);
    return sendSuccess(res, u);
  })
);
