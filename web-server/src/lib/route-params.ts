import type { Request } from "express";

/**
 * A named route parameter as a string.
 *
 * Express 5's types declare every param as `string | string[]`, because path-to-regexp v8
 * wildcards (`/*splat`) capture several segments. Named `:param`s are always a single string
 * at runtime; this helper narrows them in one place instead of casting at each call site.
 */
export function routeParam(req: Request, name: string): string {
  const value = (req.params as Record<string, string | string[] | undefined>)[name];
  if (Array.isArray(value)) return value.join("/");
  return value ?? "";
}
