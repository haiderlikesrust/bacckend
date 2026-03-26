import { Router } from "express";
import { z } from "zod";
import { NotificationType, PvpStatus, PvpType } from "@prisma/client";
import { authRequired } from "../middleware/authRequired.js";
import { validate } from "../middleware/validate.js";
import { getPrisma } from "../lib/prisma.js";
import { AppError, ErrorCodes } from "../lib/errors.js";
import { sendSuccess } from "../utils/response.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { createNotification } from "../services/notification.service.js";
import { getIo } from "../socket.js";
import { parsedParams, parsedQuery } from "../utils/route.js";

export const pvpRouter = Router();
pvpRouter.use(authRequired);

pvpRouter.post(
  "/pvp/challenges",
  validate({
    body: z.object({
      opponentId: z.string().uuid(),
      type: z.nativeEnum(PvpType),
      durationDays: z.coerce.number().int().min(1).max(365),
      targetValue: z.coerce.number().optional().nullable(),
      customRules: z.record(z.string(), z.any()).optional().nullable(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { opponentId, type, durationDays, targetValue, customRules } = req.body as {
      opponentId: string;
      type: PvpType;
      durationDays: number;
      targetValue?: number | null;
      customRules?: Record<string, unknown> | null;
    };
    if (opponentId === req.userId) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, "Cannot challenge yourself", 400);
    }
    const opp = await getPrisma().user.findFirst({
      where: { id: opponentId, isActive: true },
    });
    if (!opp) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Opponent not found", 404);
    const c = await getPrisma().pvpChallenge.create({
      data: {
        challengerId: req.userId!,
        opponentId,
        type,
        durationDays,
        targetValue: targetValue ?? null,
        customRules:
          customRules === null || customRules === undefined ? undefined : JSON.parse(JSON.stringify(customRules)),
        status: PvpStatus.pending,
      },
    });
    await createNotification({
      userId: opponentId,
      type: NotificationType.challenge_invite,
      title: "PvP challenge",
      body: "You have a new challenge invite",
      payload: { challengeId: c.id },
    });
    return sendSuccess(res, c, undefined, 201);
  })
);

pvpRouter.get(
  "/pvp/challenges",
  validate({
    query: z.object({
      status: z.nativeEnum(PvpStatus).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { status } = parsedQuery<{ status?: PvpStatus }>(req);
    const list = await getPrisma().pvpChallenge.findMany({
      where: {
        OR: [{ challengerId: req.userId! }, { opponentId: req.userId! }],
        ...(status ? { status } : {}),
      },
      orderBy: { createdAt: "desc" },
      include: {
        challenger: { select: { id: true, username: true, avatarUrl: true } },
        opponent: { select: { id: true, username: true, avatarUrl: true } },
        winner: { select: { id: true, username: true } },
      },
    });
    return sendSuccess(res, list);
  })
);

pvpRouter.get(
  "/pvp/challenges/:id",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const c = await getPrisma().pvpChallenge.findFirst({
      where: {
        id,
        OR: [{ challengerId: req.userId! }, { opponentId: req.userId! }],
      },
      include: {
        challenger: { select: { id: true, username: true, avatarUrl: true } },
        opponent: { select: { id: true, username: true, avatarUrl: true } },
        winner: { select: { id: true, username: true } },
        progress: { orderBy: { recordedAt: "desc" }, take: 100 },
      },
    });
    if (!c) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Challenge not found", 404);
    return sendSuccess(res, c);
  })
);

pvpRouter.put(
  "/pvp/challenges/:id/accept",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const c = await getPrisma().pvpChallenge.findFirst({
      where: {
        id,
        opponentId: req.userId!,
        status: PvpStatus.pending,
      },
    });
    if (!c) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Challenge not found", 404);
    const start = new Date();
    const end = new Date(start.getTime() + c.durationDays * 86400000);
    const updated = await getPrisma().pvpChallenge.update({
      where: { id: c.id },
      data: { status: PvpStatus.active, startDate: start, endDate: end },
    });
    await createNotification({
      userId: c.challengerId,
      type: NotificationType.challenge_update,
      title: "Challenge accepted",
      body: "Your challenge was accepted",
      payload: { challengeId: c.id },
    });
    return sendSuccess(res, updated);
  })
);

pvpRouter.put(
  "/pvp/challenges/:id/decline",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const c = await getPrisma().pvpChallenge.findFirst({
      where: {
        id,
        opponentId: req.userId!,
        status: PvpStatus.pending,
      },
    });
    if (!c) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Challenge not found", 404);
    const updated = await getPrisma().pvpChallenge.update({
      where: { id: c.id },
      data: { status: PvpStatus.declined },
    });
    return sendSuccess(res, updated);
  })
);

pvpRouter.get(
  "/pvp/challenges/:id/progress",
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const c = await getPrisma().pvpChallenge.findFirst({
      where: {
        id,
        OR: [{ challengerId: req.userId! }, { opponentId: req.userId! }],
      },
    });
    if (!c) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Challenge not found", 404);
    const latest = await getPrisma().pvpProgress.groupBy({
      by: ["userId"],
      where: { challengeId: c.id },
      _max: { recordedAt: true },
    });
    const out: { userId: string; currentValue: number; recordedAt: Date }[] = [];
    for (const row of latest) {
      const p = await getPrisma().pvpProgress.findFirst({
        where: {
          challengeId: c.id,
          userId: row.userId,
          recordedAt: row._max.recordedAt ?? undefined,
        },
      });
      if (p) out.push({ userId: p.userId, currentValue: p.currentValue, recordedAt: p.recordedAt });
    }
    return sendSuccess(res, out);
  })
);

pvpRouter.post(
  "/pvp/challenges/:id/progress",
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({ currentValue: z.coerce.number() }),
  }),
  asyncHandler(async (req, res) => {
    const { id } = parsedParams<{ id: string }>(req);
    const c = await getPrisma().pvpChallenge.findFirst({
      where: {
        id,
        status: PvpStatus.active,
        OR: [{ challengerId: req.userId! }, { opponentId: req.userId! }],
      },
    });
    if (!c) throw new AppError(ErrorCodes.RESOURCE_NOT_FOUND, "Challenge not found", 404);
    if (!["weight_loss", "custom"].includes(c.type)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        "Manual progress only for weight_loss or custom",
        400
      );
    }
    const p = await getPrisma().pvpProgress.create({
      data: {
        challengeId: c.id,
        userId: req.userId!,
        currentValue: req.body.currentValue,
      },
    });
    const other = c.challengerId === req.userId! ? c.opponentId : c.challengerId;
    getIo()?.to(`user:${req.userId!}`).emit("pvp:progress_update", {
      challengeId: c.id,
      userId: req.userId,
      currentValue: p.currentValue,
    });
    getIo()?.to(`user:${other}`).emit("pvp:progress_update", {
      challengeId: c.id,
      userId: req.userId,
      currentValue: p.currentValue,
    });
    getIo()?.to(`challenge:${c.id}`).emit("pvp:progress_update", {
      challengeId: c.id,
      userId: req.userId,
      currentValue: p.currentValue,
    });
    return sendSuccess(res, p, undefined, 201);
  })
);
