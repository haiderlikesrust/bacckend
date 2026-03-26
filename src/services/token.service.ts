import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { loadEnv } from "../config/env.js";
import { getPrisma } from "../lib/prisma.js";

const SALT_ROUNDS = 10;

export function signAccessToken(userId: string): string {
  const env = loadEnv();
  return jwt.sign({ sub: userId }, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_EXPIRES_IN,
  } as jwt.SignOptions);
}

export function parseRefreshExpiresMs(): number {
  const env = loadEnv();
  const s = env.JWT_REFRESH_EXPIRES_IN;
  const m = s.match(/^(\d+)([dhms])$/);
  if (!m) return 7 * 24 * 60 * 60 * 1000;
  const n = Number(m[1]);
  const u = m[2];
  const mult = u === "d" ? 86400000 : u === "h" ? 3600000 : u === "m" ? 60000 : 1000;
  return n * mult;
}

export async function issueRefreshToken(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const prisma = getPrisma();
  const id = randomUUID();
  const secret = randomBytes(32).toString("hex");
  const token = `${id}.${secret}`;
  const tokenHash = await bcrypt.hash(secret, SALT_ROUNDS);
  const expiresAt = new Date(Date.now() + parseRefreshExpiresMs());
  await prisma.refreshToken.create({
    data: { id, userId, tokenHash, expiresAt },
  });
  return { token, expiresAt };
}

export async function rotateRefreshToken(
  presentedToken: string
): Promise<{ userId: string; accessToken: string; refreshToken: string; refreshExpiresAt: Date } | null> {
  const prisma = getPrisma();
  const dot = presentedToken.indexOf(".");
  if (dot < 1) return null;
  const id = presentedToken.slice(0, dot);
  const secret = presentedToken.slice(dot + 1);
  if (!secret) return null;
  const row = await prisma.refreshToken.findUnique({
    where: { id },
    include: { user: true },
  });
  if (!row || row.expiresAt < new Date() || !row.user.isActive) return null;
  const ok = await bcrypt.compare(secret, row.tokenHash);
  if (!ok) return null;
  await prisma.refreshToken.delete({ where: { id: row.id } });
  const accessToken = signAccessToken(row.userId);
  const { token: newRefresh, expiresAt } = await issueRefreshToken(row.userId);
  return { userId: row.userId, accessToken, refreshToken: newRefresh, refreshExpiresAt: expiresAt };
}

export async function revokeAllRefreshTokens(userId: string) {
  await getPrisma().refreshToken.deleteMany({ where: { userId } });
}
