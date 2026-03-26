import { Router } from "express";
import { getPrisma } from "../lib/prisma.js";
import { sendSuccess } from "../utils/response.js";
import { asyncHandler } from "../utils/asyncHandler.js";

export const badgesRouter = Router();

badgesRouter.get(
  "/badges",
  asyncHandler(async (_req, res) => {
    const badges = await getPrisma().badge.findMany({ orderBy: { name: "asc" } });
    return sendSuccess(res, badges);
  })
);
