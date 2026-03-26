import type { NotificationType, Prisma } from "@prisma/client";
import { getPrisma } from "../lib/prisma.js";
import { enqueueFcmForUser } from "../queues/fcm.queue.js";
import { getIo } from "../socket.js";

export async function createNotification(data: {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  payload?: Prisma.InputJsonValue;
}) {
  const n = await getPrisma().notification.create({ data });
  getIo()?.to(`user:${data.userId}`).emit("notification:new", { notificationId: n.id });
  void enqueueFcmForUser(data.userId, data.title, data.body, { notificationId: n.id });
  return n;
}
