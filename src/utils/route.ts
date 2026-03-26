import type { Request } from "express";

/** Call after validate() so Zod-parsed values are reflected. */
export function parsedQuery<T extends Record<string, unknown>>(req: Request): T {
  return req.query as unknown as T;
}

export function parsedParams<T extends Record<string, string>>(req: Request): T {
  return req.params as unknown as T;
}
