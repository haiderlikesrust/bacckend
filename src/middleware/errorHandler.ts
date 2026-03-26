import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError, ErrorCodes } from "../lib/errors.js";
import { sendError } from "../utils/response.js";

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
) {
  if (err instanceof ZodError) {
    const message = err.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ");
    return sendError(res, ErrorCodes.VALIDATION_ERROR, message, 400);
  }
  if (err instanceof AppError) {
    return sendError(res, err.code, err.message, err.statusCode);
  }
  console.error(err);
  return sendError(
    res,
    ErrorCodes.INTERNAL,
    "An unexpected error occurred",
    500
  );
}
