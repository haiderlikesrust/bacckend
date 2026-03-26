import type { RedisReply } from "rate-limit-redis";
import rateLimit from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { getRedis } from "../lib/redis.js";
import { sendError } from "../utils/response.js";
import { ErrorCodes } from "../lib/errors.js";

function redisSendCommand(...args: string[]): Promise<RedisReply> {
  return getRedis().call(args[0], ...(args.slice(1) as string[])) as Promise<RedisReply>;
}

export function createUserRateLimiter(windowMs: number, max: number) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const uid = (req as { userId?: string }).userId;
      if (uid) return `user:${uid}`;
      return `ip:${req.ip ?? "unknown"}`;
    },
    store: new RedisStore({
      sendCommand: redisSendCommand,
    }),
    handler: (_req, res) => {
      sendError(res, ErrorCodes.RATE_LIMITED, "Too many requests", 429);
    },
  });
}

export const defaultUserLimiter = createUserRateLimiter(60_000, 100);

export const scanLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const uid = (req as { userId?: string }).userId;
    if (uid) return `scan:user:${uid}`;
    return `scan:ip:${req.ip ?? "unknown"}`;
  },
  store: new RedisStore({
    sendCommand: redisSendCommand,
  }),
  handler: (_req, res) => {
    sendError(res, ErrorCodes.RATE_LIMITED, "Scan rate limit exceeded", 429);
  },
});
