import fs from "node:fs";
import admin from "firebase-admin";
import { loadEnv } from "../config/env.js";
import { getPrisma } from "../lib/prisma.js";

let initialized = false;

function ensureInit() {
  if (initialized) return;
  const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (credPath && fs.existsSync(credPath)) {
    admin.initializeApp({
      credential: admin.credential.cert(JSON.parse(fs.readFileSync(credPath, "utf8")) as admin.ServiceAccount),
    });
    initialized = true;
    return;
  }
  const env = loadEnv();
  if (env.FCM_PROJECT_ID && process.env.FCM_CLIENT_EMAIL && process.env.FCM_PRIVATE_KEY) {
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: env.FCM_PROJECT_ID,
        clientEmail: process.env.FCM_CLIENT_EMAIL,
        privateKey: process.env.FCM_PRIVATE_KEY.replace(/\\n/g, "\n"),
      }),
    });
    initialized = true;
  }
}

export async function sendFcmToUser(
  userId: string,
  title: string,
  body: string,
  data?: Record<string, string>
) {
  try {
    ensureInit();
    if (!initialized) return;
    const devices = await getPrisma().userDevice.findMany({ where: { userId } });
    if (devices.length === 0) return;
    const messaging = admin.messaging();
    await messaging.sendEachForMulticast({
      tokens: devices.map((d) => d.token),
      notification: { title, body },
      data: data
        ? Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)]))
        : undefined,
    });
  } catch (e) {
    console.error("FCM send failed", e);
  }
}
