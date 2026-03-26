import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { loadEnv } from "../config/env.js";

let client: S3Client | null = null;

function getS3(): S3Client | null {
  const env = loadEnv();
  if (!env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) return null;
  if (!client) {
    client = new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT || undefined,
      forcePathStyle: Boolean(env.S3_ENDPOINT),
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      },
    });
  }
  return client;
}

function extFromMime(contentType: string): string {
  const m = contentType.split(";")[0].trim().toLowerCase();
  if (m === "image/jpeg" || m === "image/jpg") return ".jpg";
  if (m === "image/png") return ".png";
  if (m === "image/webp") return ".webp";
  if (m === "image/gif") return ".gif";
  return ".bin";
}

async function uploadToLocalDisk(
  buffer: Buffer,
  contentType: string,
  prefix: string
): Promise<string> {
  const env = loadEnv();
  const root = env.LOCAL_UPLOAD_DIR!.trim();
  const resolvedRoot = path.resolve(root);
  const id = randomUUID();
  const key = `${prefix}/${id}${extFromMime(contentType)}`;
  const filePath = path.join(resolvedRoot, key);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, buffer);
  const base = (env.PUBLIC_BASE_URL || `http://localhost:${env.PORT}`).replace(/\/$/, "");
  return `${base}/v1/uploads/${key.replace(/\\/g, "/")}`;
}

export async function uploadPublicImage(
  buffer: Buffer,
  contentType: string,
  prefix: string
): Promise<string> {
  const env = loadEnv();

  if (env.LOCAL_UPLOAD_DIR?.trim()) {
    return uploadToLocalDisk(buffer, contentType, prefix);
  }

  const s3 = getS3();
  const key = `${prefix}/${randomUUID()}`;
  if (s3) {
    await s3.send(
      new PutObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: key,
        Body: buffer,
        ContentType: contentType,
      })
    );
    if (env.S3_PUBLIC_BASE_URL) {
      return `${env.S3_PUBLIC_BASE_URL.replace(/\/$/, "")}/${key}`;
    }
    if (env.S3_ENDPOINT) {
      return `${env.S3_ENDPOINT.replace(/\/$/, "")}/${env.S3_BUCKET}/${key}`;
    }
    return `s3://${env.S3_BUCKET}/${key}`;
  }
  const b64 = buffer.toString("base64");
  return `data:${contentType};base64,${b64}`;
}
