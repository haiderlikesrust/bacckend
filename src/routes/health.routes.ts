import { Router } from "express";
import { getPrisma } from "../lib/prisma.js";
import { getRedis } from "../lib/redis.js";
import { sendSuccess } from "../utils/response.js";
import { asyncHandler } from "../utils/asyncHandler.js";

export const healthRouter = Router();

healthRouter.get(
  "/health",
  asyncHandler(async (_req, res) => {
    let db = "ok";
    let redis = "ok";
    try {
      await getPrisma().$queryRaw`SELECT 1`;
    } catch {
      db = "error";
    }
    try {
      await getRedis().ping();
    } catch {
      redis = "error";
    }
    const status = db === "ok" && redis === "ok" ? 200 : 503;
    return sendSuccess(res, { db, redis }, undefined, status);
  })
);
