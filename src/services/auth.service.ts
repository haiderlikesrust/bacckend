import bcrypt from "bcrypt";
import appleSignin from "apple-signin-auth";
import { OAuth2Client } from "google-auth-library";
import type { Tier } from "@prisma/client";
import { loadEnv } from "../config/env.js";
import { AppError, ErrorCodes } from "../lib/errors.js";
import { getPrisma } from "../lib/prisma.js";
import { issueRefreshToken, signAccessToken } from "./token.service.js";

const SALT = 10;

async function ensureUniqueUsername(base: string): Promise<string> {
  const prisma = getPrisma();
  let u = base.slice(0, 24).replace(/[^a-zA-Z0-9_]/g, "_") || "user";
  let candidate = u;
  let n = 0;
  while (await prisma.user.findUnique({ where: { username: candidate } })) {
    n += 1;
    candidate = `${u}_${n}`;
  }
  return candidate;
}

export async function register(input: {
  username: string;
  email: string;
  password: string;
}) {
  const prisma = getPrisma();
  const exists = await prisma.user.findFirst({
    where: { OR: [{ email: input.email.toLowerCase() }, { username: input.username }] },
  });
  if (exists) {
    throw new AppError(ErrorCodes.CONFLICT, "Email or username already in use", 409);
  }
  const passwordHash = await bcrypt.hash(input.password, SALT);
  const user = await prisma.user.create({
    data: {
      username: input.username,
      email: input.email.toLowerCase(),
      passwordHash,
      nutritionGoal: {
        create: {
          calorieTarget: 2000,
          proteinTarget: 150,
          carbTarget: 200,
          fatTarget: 70,
        },
      },
    },
  });
  const accessToken = signAccessToken(user.id);
  const { token: refreshToken, expiresAt } = await issueRefreshToken(user.id);
  return { user: sanitizeUser(user), accessToken, refreshToken, refreshExpiresAt: expiresAt };
}

export async function login(input: { email: string; password: string }) {
  const prisma = getPrisma();
  const user = await prisma.user.findFirst({
    where: { email: input.email.toLowerCase(), isActive: true },
  });
  if (!user?.passwordHash) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, "Invalid credentials", 401);
  }
  const match = await bcrypt.compare(input.password, user.passwordHash);
  if (!match) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, "Invalid credentials", 401);
  }
  const accessToken = signAccessToken(user.id);
  const { token: refreshToken, expiresAt } = await issueRefreshToken(user.id);
  return { user: sanitizeUser(user), accessToken, refreshToken, refreshExpiresAt: expiresAt };
}

export function sanitizeUser(user: {
  id: string;
  username: string;
  email: string;
  avatarUrl: string | null;
  bio: string | null;
  streakCount: number;
  longestStreak: number;
  totalXp: number;
  tier: Tier;
  createdAt: Date;
}) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
    streakCount: user.streakCount,
    longestStreak: user.longestStreak,
    totalXp: user.totalXp,
    tier: user.tier,
    createdAt: user.createdAt,
  };
}

export async function oauthGoogle(idToken: string) {
  const env = loadEnv();
  if (!env.GOOGLE_CLIENT_ID) {
    throw new AppError(ErrorCodes.INTERNAL, "Google OAuth not configured", 503);
  }
  const client = new OAuth2Client(env.GOOGLE_CLIENT_ID);
  const ticket = await client.verifyIdToken({
    idToken,
    audience: env.GOOGLE_CLIENT_ID,
  });
  const payload = ticket.getPayload();
  if (!payload?.email) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, "Invalid Google token", 401);
  }
  const email = payload.email.toLowerCase();
  const prisma = getPrisma();
  let user = await prisma.user.findFirst({ where: { email, isActive: true } });
  if (!user) {
    const base =
      (payload.email?.split("@")[0] ?? "user").replace(/[^a-zA-Z0-9_]/g, "_") || "user";
    const username = await ensureUniqueUsername(base);
    user = await prisma.user.create({
      data: {
        username,
        email,
        passwordHash: null,
        avatarUrl: payload.picture ?? null,
        nutritionGoal: {
          create: {
            calorieTarget: 2000,
            proteinTarget: 150,
            carbTarget: 200,
            fatTarget: 70,
          },
        },
      },
    });
  }
  const accessToken = signAccessToken(user.id);
  const { token: refreshToken, expiresAt } = await issueRefreshToken(user.id);
  return { user: sanitizeUser(user), accessToken, refreshToken, refreshExpiresAt: expiresAt };
}

export async function oauthApple(identityToken: string, name?: { firstName?: string; lastName?: string }) {
  const env = loadEnv();
  if (!env.APPLE_CLIENT_ID) {
    throw new AppError(ErrorCodes.INTERNAL, "Apple OAuth not configured", 503);
  }
  const payload = await appleSignin.verifyIdToken(identityToken, {
    audience: env.APPLE_CLIENT_ID,
    ignoreExpiration: false,
  });
  const sub = payload.sub;
  const appleUsername = `apple_${sub.replace(/-/g, "")}`;
  const emailRaw = typeof payload.email === "string" ? payload.email.toLowerCase() : undefined;
  const prisma = getPrisma();
  let user = await prisma.user.findUnique({ where: { username: appleUsername } });
  if (!user && emailRaw) {
    user = await prisma.user.findFirst({ where: { email: emailRaw, isActive: true } });
  }
  if (!user) {
    const email = emailRaw ?? `${appleUsername}@users.apple.local`;
    user = await prisma.user.create({
      data: {
        username: appleUsername,
        email,
        passwordHash: null,
        nutritionGoal: {
          create: {
            calorieTarget: 2000,
            proteinTarget: 150,
            carbTarget: 200,
            fatTarget: 70,
          },
        },
      },
    });
  }
  void name;
  const accessToken = signAccessToken(user.id);
  const { token: refreshToken, expiresAt } = await issueRefreshToken(user.id);
  return { user: sanitizeUser(user), accessToken, refreshToken, refreshExpiresAt: expiresAt };
}

export function tierFromXp(totalXp: number): Tier {
  if (totalXp >= 10000) return "diamond";
  if (totalXp >= 4000) return "platinum";
  if (totalXp >= 1500) return "gold";
  if (totalXp >= 500) return "silver";
  return "bronze";
}
