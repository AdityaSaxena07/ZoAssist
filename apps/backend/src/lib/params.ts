import type { Request } from "express";

/**
 * Returns a route param as a single string.
 * Express 5 types params as `string | string[] | undefined`; routes here only
 * declare single-segment params, so we normalise to a string ("" if absent).
 */
export function getParam(req: Request, name: string): string {
  const value = req.params[name];
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}
