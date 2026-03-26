import { Redis } from "ioredis";
import { loadEnv } from "../config/env.js";

let client: Redis | null = null;

export function getRedis(): Redis {
  if (!client) {
    const env = loadEnv();
    client = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  }
  return client;
}
