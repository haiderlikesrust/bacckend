import type { NextFunction, Request, Response } from "express";
import type { AnyZodObject, z } from "zod";

type Schema = {
  body?: AnyZodObject;
  query?: AnyZodObject;
  params?: AnyZodObject;
};

export function validate(schema: Schema) {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (schema.body) req.body = schema.body.parse(req.body);
      if (schema.query) {
        const q = schema.query.parse(req.query);
        Object.assign(req.query, q);
      }
      if (schema.params) {
        const p = schema.params.parse(req.params);
        Object.assign(req.params, p);
      }
      next();
    } catch (e) {
      next(e);
    }
  };
}

export type InferBody<S extends AnyZodObject> = z.infer<S>;
