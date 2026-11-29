import type { NextFunction, Request, Response } from "express";

/**
 * Express 5 leaves `req.body` undefined when no body parser ran (e.g. GET, or a request
 * without a JSON content type). Express 4 always provided `{}`, and handlers here
 * destructure `req.body` freely, so restore that default once, right after the body parsers.
 */
export function defaultEmptyBody(req: Request, _res: Response, next: NextFunction): void {
  if (req.body === undefined) req.body = {};
  next();
}
