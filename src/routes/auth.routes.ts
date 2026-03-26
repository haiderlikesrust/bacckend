import { Router } from "express";
import { z } from "zod";
import { authRequired } from "../middleware/authRequired.js";
import { validate } from "../middleware/validate.js";
import * as authService from "../services/auth.service.js";
import { rotateRefreshToken, revokeAllRefreshTokens } from "../services/token.service.js";
import { sendSuccess } from "../utils/response.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { AppError, ErrorCodes } from "../lib/errors.js";

export const authRouter = Router();

authRouter.post(
  "/register",
  validate({
    body: z.object({
      username: z.string().min(2).max(32),
      email: z.string().email(),
      password: z.string().min(8).max(128),
    }),
  }),
  asyncHandler(async (req, res) => {
    const out = await authService.register(req.body);
    return sendSuccess(res, out, undefined, 201);
  })
);

authRouter.post(
  "/login",
  validate({
    body: z.object({
      email: z.string().email(),
      password: z.string(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const out = await authService.login(req.body);
    return sendSuccess(res, out);
  })
);

authRouter.post(
  "/refresh",
  validate({
    body: z.object({ refreshToken: z.string() }),
  }),
  asyncHandler(async (req, res) => {
    const out = await rotateRefreshToken(req.body.refreshToken);
    if (!out) {
      throw new AppError(ErrorCodes.UNAUTHORIZED, "Invalid refresh token", 401);
    }
    return sendSuccess(res, {
      accessToken: out.accessToken,
      refreshToken: out.refreshToken,
      refreshExpiresAt: out.refreshExpiresAt,
    });
  })
);

authRouter.post(
  "/logout",
  authRequired,
  asyncHandler(async (req, res) => {
    await revokeAllRefreshTokens(req.userId!);
    return sendSuccess(res, { ok: true });
  })
);

authRouter.post(
  "/oauth/google",
  validate({
    body: z.object({ idToken: z.string() }),
  }),
  asyncHandler(async (req, res) => {
    const out = await authService.oauthGoogle(req.body.idToken);
    return sendSuccess(res, out);
  })
);

authRouter.post(
  "/oauth/apple",
  validate({
    body: z.object({
      identityToken: z.string(),
      user: z
        .object({
          name: z
            .object({
              firstName: z.string().optional(),
              lastName: z.string().optional(),
            })
            .optional(),
        })
        .optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const out = await authService.oauthApple(
      req.body.identityToken,
      req.body.user?.name
    );
    return sendSuccess(res, out);
  })
);
