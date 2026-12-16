/**
 * TEAM-A01 (16 Dec 2026): ONE platform-admin policy for every server route.
 * The owner email, VERIFIED by Firebase (Google sign-in always is), and — when ADMIN_UIDS is set — one of
 * those exact Firebase UIDs. Used by the admin portal, the Team APIs and the AI-rules routes.
 * (Firestore rules cannot read ADMIN_UIDS; there the rule is email + email_verified.)
 */
import { OWNER_EMAIL } from "../../src/lib/access.ts";

export const PLATFORM_ADMIN_EMAIL = OWNER_EMAIL;

export type PlatformAdminCheck = "ok" | "not_admin" | "email_not_verified";

export function platformAdminCheck(user: { email?: unknown; email_verified?: unknown; uid?: unknown } | null | undefined, adminUids = process.env.ADMIN_UIDS): PlatformAdminCheck {
  const email = String(user?.email || "").trim().toLowerCase();
  if (!email || email !== PLATFORM_ADMIN_EMAIL) return "not_admin";
  if (user?.email_verified !== true) return "email_not_verified";
  const allow = String(adminUids || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (allow.length > 0 && !allow.includes(String(user?.uid || ""))) return "not_admin";
  return "ok";
}

export function isVerifiedPlatformAdmin(user: { email?: unknown; email_verified?: unknown; uid?: unknown } | null | undefined): boolean {
  return platformAdminCheck(user) === "ok";
}