import { z } from "zod";

export const cursorQuerySchema = z.object({
  limit: z.coerce.number().min(1).max(100).default(20),
  cursor: z.string().optional(),
});

export type CursorPayload = { id: string; t: string };

export function encodeCursor(id: string, isoDate: string): string {
  return Buffer.from(JSON.stringify({ id, t: isoDate }), "utf8").toString("base64url");
}

export function decodeCursor(raw: string | undefined): CursorPayload | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as CursorPayload;
    if (j?.id && j?.t) return j;
    return null;
  } catch {
    return null;
  }
}
