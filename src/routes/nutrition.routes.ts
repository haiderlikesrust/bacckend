import { Router } from "express";
import { z } from "zod";
import { authRequired } from "../middleware/authRequired.js";
import { scanLimiter } from "../middleware/rateLimit.js";
import { uploadMemory } from "../middleware/upload.js";
import { validate } from "../middleware/validate.js";
import { getPrisma } from "../lib/prisma.js";
import { AppError, ErrorCodes } from "../lib/errors.js";
import { scanFoodImage } from "../services/openai-scan.service.js";
import { onMealLogged } from "../services/gamification.service.js";
import { syncPvpProgressFromNutrition } from "../services/pvp-sync.service.js";
import { processUploadImage } from "../utils/image.js";
import { uploadPublicImage } from "../services/storage.service.js";
import { sendSuccess } from "../utils/response.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { cursorQuerySchema, decodeCursor, encodeCursor } from "../utils/pagination.js";
import { parsedParams, parsedQuery } from "../utils/route.js";
import { MealType, LogSource } from "@prisma/client";

export const nutritionRouter = Router();
nutritionRouter.use(authRequired);

nutritionRouter.post(
  "/scan",
  scanLimiter,
  uploadMemory.single("image"),
  asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, "image file required", 400);
    }
    const processed = await processUploadImage(file.buffer, file.mimetype);
    const result = await scanFoodImage(req.userId!, processed.buffer, processed.mime);
    return sendSuccess(res, {
      food_name: result.food_name,
      calories: result.calories,
      protein: result.protein_g,
      carbs: result.carbs_g,
      fat: result.fat_g,
      fiber_g: result.fiber_g,
      serving_description: result.serving_description,
      confidence: result.confidence,
    });
  })
);

nutritionRouter.post(
  "/log",
  validate({
    body: z.object({
      loggedAt: z.string().datetime(),
      mealType: z.nativeEnum(MealType),
      foodName: z.string().min(1),
      calories: z.number().int().nonnegative(),
      proteinG: z.number().nonnegative(),
      carbsG: z.number().nonnegative(),
      fatG: z.number().nonnegative(),
      fiberG: z.number().nonnegative().optional(),
      imageUrl: z.string().url().optional().nullable(),
      source: z.nativeEnum(LogSource),
    }),
  }),
  asyncHandler(async (req, res) => {
    const body = req.body as {
      loggedAt: string;
      mealType: MealType;
      foodName: string;
      calories: number;
      proteinG: number;
      carbsG: number;
      fatG: number;
      fiberG?: number;
      imageUrl?: string | null;
      source: LogSource;
    };
    const log = await getPrisma().nutritionLog.create({
      data: {
        userId: req.userId!,
        loggedAt: new Date(body.loggedAt),
        mealType: body.mealType,
        foodName: body.foodName,
        calories: body.calories,
        proteinG: body.proteinG,
        carbsG: body.carbsG,
        fatG: body.fatG,
        fiberG: body.fiberG ?? 0,
        imageUrl: body.imageUrl ?? null,
        source: body.source,
      },
    });
    await onMealLogged(req.userId!, log.id, log.loggedAt);
    await syncPvpProgressFromNutrition(req.userId!, log.loggedAt);
    return sendSuccess(res, log, undefined, 201);
  })
);

nutritionRouter.get(
  "/logs",
  validate({
    query: cursorQuerySchema.extend({
      from: z.string().min(1),
      to: z.string().min(1),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { limit, cursor, from, to } = parsedQuery<{
      limit: number;
      cursor?: string;
      from: string;
      to: string;
    }>(req);
    const fromD = new Date(from);
    const toD = new Date(to);
    const cur = decodeCursor(cursor);
    const logs = await getPrisma().nutritionLog.findMany({
      where: {
        userId: req.userId!,
        loggedAt: { gte: fromD, lte: toD },
        ...(cur
          ? {
              OR: [
                { loggedAt: { lt: new Date(cur.t) } },
                { loggedAt: new Date(cur.t), id: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ loggedAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const hasMore = logs.length > limit;
    const page = hasMore ? logs.slice(0, limit) : logs;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeCursor(last.id, last.loggedAt.toISOString()) : undefined;
    return sendSuccess(res, page, { nextCursor, hasMore });
  })
);

nutritionRouter.get(
  "/logs/:date",
  validate({
    params: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  }),
  asyncHandler(async (req, res) => {
    const { date } = parsedParams<{ date: string }>(req);
    const [y, m, d] = date.split("-").map(Number);
    const start = new Date(Date.UTC(y, m - 1, d));
    const end = new Date(Date.UTC(y, m - 1, d + 1));
    const logs = await getPrisma().nutritionLog.findMany({
      where: { userId: req.userId!, loggedAt: { gte: start, lt: end } },
      orderBy: { loggedAt: "asc" },
    });
    return sendSuccess(res, logs);
  })
);

nutritionRouter.get(
  "/summary/:date",
  validate({
    params: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  }),
  asyncHandler(async (req, res) => {
    const { date } = parsedParams<{ date: string }>(req);
    const [y, m, d] = date.split("-").map(Number);
    const start = new Date(Date.UTC(y, m - 1, d));
    const end = new Date(Date.UTC(y, m - 1, d + 1));
    const agg = await getPrisma().nutritionLog.aggregate({
      where: { userId: req.userId!, loggedAt: { gte: start, lt: end } },
      _sum: {
        calories: true,
        proteinG: true,
        carbsG: true,
        fatG: true,
        fiberG: true,
      },
      _count: true,
    });
    return sendSuccess(res, {
      date,
      calories: agg._sum.calories ?? 0,
      protein_g: agg._sum.proteinG ?? 0,
      carbs_g: agg._sum.carbsG ?? 0,
      fat_g: agg._sum.fatG ?? 0,
      fiber_g: agg._sum.fiberG ?? 0,
      mealCount: agg._count,
    });
  })
);

nutritionRouter.put(
  "/goals",
  validate({
    body: z.object({
      calorieTarget: z.number().int().positive(),
      proteinTarget: z.number().positive(),
      carbTarget: z.number().positive(),
      fatTarget: z.number().positive(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const g = await getPrisma().nutritionGoal.upsert({
      where: { userId: req.userId! },
      create: { userId: req.userId!, ...req.body },
      update: req.body,
    });
    return sendSuccess(res, g);
  })
);

nutritionRouter.get(
  "/goals",
  asyncHandler(async (req, res) => {
    let g = await getPrisma().nutritionGoal.findUnique({ where: { userId: req.userId! } });
    if (!g) {
      g = await getPrisma().nutritionGoal.create({
        data: {
          userId: req.userId!,
          calorieTarget: 2000,
          proteinTarget: 150,
          carbTarget: 200,
          fatTarget: 70,
        },
      });
    }
    return sendSuccess(res, g);
  })
);

nutritionRouter.get(
  "/streak",
  asyncHandler(async (req, res) => {
    const u = await getPrisma().user.findUniqueOrThrow({ where: { id: req.userId! } });
    return sendSuccess(res, {
      current: u.streakCount,
      longest: u.longestStreak,
    });
  })
);

nutritionRouter.post(
  "/barcode/:code",
  validate({ params: z.object({ code: z.string().min(4).max(32) }) }),
  asyncHandler(async (req, res) => {
    const { code } = parsedParams<{ code: string }>(req);
    const url = `https://world.openfoodfacts.org/api/v0/product/${encodeURIComponent(code)}.json`;
    const r = await fetch(url);
    if (!r.ok) {
      throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Barcode lookup failed", 404);
    }
    const data = (await r.json()) as { status?: number; product?: Record<string, unknown> };
    if (data.status !== 1 || !data.product) {
      throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Product not found", 404);
    }
    const p = data.product;
    const nutriments = (p.nutriments as Record<string, number | undefined>) || {};
    const name = (p.product_name as string) || "Unknown";
    const kcal = nutriments["energy-kcal_100g"] ?? nutriments["energy-kcal"] ?? 0;
    const proteins = nutriments.proteins_100g ?? 0;
    const carbs = nutriments.carbohydrates_100g ?? 0;
    const fat = nutriments.fat_100g ?? 0;
    const fiber = nutriments.fiber_100g ?? 0;
    return sendSuccess(res, {
      food_name: name,
      calories_per_100g: kcal,
      protein_g_per_100g: proteins,
      carbs_g_per_100g: carbs,
      fat_g_per_100g: fat,
      fiber_g_per_100g: fiber,
    });
  })
);
