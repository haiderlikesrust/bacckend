import { Queue, Worker } from "bullmq";
import { bullmqConnection } from "./connection.js";
import { sendFcmToUser } from "../services/fcm.service.js";

const QUEUE = "fcm";

export const fcmQueue = new Queue(QUEUE, { connection: bullmqConnection() });

export async function enqueueFcmForUser(
  userId: string,
  title: string,
  body: string,
  data?: Record<string, string>
) {
  await fcmQueue.add(
    "send",
    { userId, title, body, data },
    { removeOnComplete: 100, attempts: 3 }
  );
}

export function createFcmWorker() {
  return new Worker(
    QUEUE,
    async (job) => {
      const { userId, title, body, data } = job.data as {
        userId: string;
        title: string;
        body: string;
        data?: Record<string, string>;
      };
      await sendFcmToUser(userId, title, body, data);
    },
    { connection: bullmqConnection() }
  );
}
