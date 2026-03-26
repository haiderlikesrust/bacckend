import { loadEnv } from "../config/env.js";

export function bullmqConnection() {
  const env = loadEnv();
  const u = new URL(env.REDIS_URL);
  const portNum = u.port ? Number(u.port) : 6379;
  return {
    host: u.hostname || "127.0.0.1",
    port: Number.isFinite(portNum) && portNum > 0 ? portNum : 6379,
    password: u.password || undefined,
    username: u.username || undefined,
  };
}
