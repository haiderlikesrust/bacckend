import sharp from "sharp";
import { AppError, ErrorCodes } from "../lib/errors.js";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_DIM = 1200;

export async function processUploadImage(buffer: Buffer, mime: string): Promise<{ buffer: Buffer; mime: string }> {
  if (buffer.length > MAX_BYTES) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, "Image exceeds 10MB", 400);
  }
  const allowed = ["image/jpeg", "image/png", "image/webp"];
  if (!allowed.includes(mime)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, "Invalid image type", 400);
  }
  const img = sharp(buffer).rotate();
  const meta = await img.metadata();
  let pipeline = img;
  if ((meta.width && meta.width > MAX_DIM) || (meta.height && meta.height > MAX_DIM)) {
    pipeline = pipeline.resize({
      width: MAX_DIM,
      height: MAX_DIM,
      fit: "inside",
      withoutEnlargement: true,
    });
  }
  const out = await pipeline.jpeg({ quality: 85 }).toBuffer();
  return { buffer: out, mime: "image/jpeg" };
}
