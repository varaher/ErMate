/** Test-only replacement for src/middleware/auth.ts — tests set req.user themselves. */
export type AuthRequest = any;
export function requireAuth(_req: any, _res: any, next: any) { next(); }