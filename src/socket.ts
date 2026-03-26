import type { Server as HttpServer } from "node:http";
import jwt from "jsonwebtoken";
import { Server as IOServer } from "socket.io";
import { loadEnv } from "./config/env.js";
import { getPrisma } from "./lib/prisma.js";

let io: IOServer | null = null;

export function initSocket(httpServer: HttpServer): IOServer {
  const env = loadEnv();
  io = new IOServer(httpServer, {
    cors: { origin: env.CORS_ORIGINS, credentials: true },
  });
  io.use(async (socket, next) => {
    try {
      const token =
        (socket.handshake.auth?.token as string | undefined) ||
        (typeof socket.handshake.headers.authorization === "string" &&
        socket.handshake.headers.authorization.startsWith("Bearer ")
          ? socket.handshake.headers.authorization.slice(7)
          : undefined);
      if (!token) {
        next(new Error("unauthorized"));
        return;
      }
      const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as { sub: string };
      const user = await getPrisma().user.findFirst({
        where: { id: decoded.sub, isActive: true },
      });
      if (!user) {
        next(new Error("unauthorized"));
        return;
      }
      socket.data.userId = user.id;
      next();
    } catch {
      next(new Error("unauthorized"));
    }
  });
  io.on("connection", (socket) => {
    const userId = socket.data.userId as string;
    void socket.join(`user:${userId}`);
    socket.on("join_challenge", async (challengeId: string) => {
      const c = await getPrisma().pvpChallenge.findFirst({
        where: {
          id: challengeId,
          OR: [{ challengerId: userId }, { opponentId: userId }],
        },
      });
      if (c) void socket.join(`challenge:${challengeId}`);
    });
    socket.on("join_community", async (communityId: string) => {
      const m = await getPrisma().communityMember.findUnique({
        where: { communityId_userId: { communityId, userId } },
      });
      if (m) void socket.join(`community:${communityId}`);
    });
  });
  return io;
}

export function getIo(): IOServer | null {
  return io;
}
