import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { loadEnv } from "../config/env.js";
import { AppError, ErrorCodes } from "../lib/errors.js";
import { getPrisma } from "../lib/prisma.js";

type JwtPayload = { sub: string };

export async function authRequired(req: Request, _res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      throw new AppError(ErrorCodes.UNAUTHORIZED, "Missing or invalid authorization", 401);
    }
    const token = header.slice(7);
    const env = loadEnv();
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as JwtPayload;
    if (!decoded.sub) {
      throw new AppError(ErrorCodes.UNAUTHORIZED, "Invalid token", 401);
    }
    const user = await getPrisma().user.findFirst({
      where: { id: decoded.sub, isActive: true },
    });
    if (!user) {
      throw new AppError(ErrorCodes.UNAUTHORIZED, "User not found", 401);
    }
    req.userId = user.id;
    req.user = user;
    next();
  } catch (e) {
    if (e instanceof jwt.JsonWebTokenError || e instanceof jwt.TokenExpiredError) {
      next(new AppError(ErrorCodes.UNAUTHORIZED, "Invalid or expired token", 401));
      return;
    }
    next(e);
  }
}
