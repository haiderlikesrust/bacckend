import crypto from "node:crypto";
import OpenAI from "openai";
import { loadEnv } from "../config/env.js";
import { AppError, ErrorCodes } from "../lib/errors.js";
import { getRedis } from "../lib/redis.js";
import { getPrisma } from "../lib/prisma.js";

const SYSTEM = `You are a nutrition expert AI. Analyze the food in this image.
Return JSON only: { "food_name", "serving_description", "calories", 
"protein_g", "carbs_g", "fat_g", "fiber_g", "confidence_score" (0-1) }.
Estimate based on visible portion size.`;

export type ScanResult = {
  food_name: string;
  serving_description?: string;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number;
  confidence: number;
};

export async function scanFoodImage(
  userId: string,
  buffer: Buffer,
  mimeType: string
): Promise<ScanResult> {
  const env = loadEnv();
  if (!env.OPENAI_API_KEY) {
    throw new AppError(ErrorCodes.INTERNAL, "OpenAI not configured", 503);
  }
  const hash = crypto.createHash("sha256").update(buffer).digest("hex");
  const redis = getRedis();
  const cacheKey = `scan:${hash}`;
  const cached = await redis.get(cacheKey);
  if (cached) {
    return JSON.parse(cached) as ScanResult;
  }
  const started = Date.now();
  const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  const b64 = buffer.toString("base64");
  const dataUrl = `data:${mimeType};base64,${b64}`;
  const completion = await openai.chat.completions.create({
    model: "gpt-4o",
    messages: [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content: [
          { type: "text", text: "Analyze this food image." },
          { type: "image_url", image_url: { url: dataUrl } },
        ],
      },
    ],
    max_tokens: 500,
  });
  const text = completion.choices[0]?.message?.content?.trim() ?? "";
  let parsed: Record<string, unknown>;
  try {
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    parsed = JSON.parse(jsonMatch ? jsonMatch[0] : text) as Record<string, unknown>;
  } catch {
    throw new AppError(ErrorCodes.AI_PARSE_ERROR, "Could not parse AI response", 422);
  }
  const result: ScanResult = {
    food_name: String(parsed.food_name ?? "Unknown"),
    serving_description: parsed.serving_description != null ? String(parsed.serving_description) : undefined,
    calories: Number(parsed.calories) || 0,
    protein_g: Number(parsed.protein_g) || 0,
    carbs_g: Number(parsed.carbs_g) || 0,
    fat_g: Number(parsed.fat_g) || 0,
    fiber_g: Number(parsed.fiber_g) || 0,
    confidence: Number(parsed.confidence_score ?? parsed.confidence ?? 0.5),
  };
  await redis.setex(cacheKey, 3600, JSON.stringify(result));
  const latency = Date.now() - started;
  await getPrisma().scanEvent.create({
    data: {
      userId,
      imageHash: hash,
      latencyMs: latency,
      model: "gpt-4o",
    },
  });
  return result;
}
