import { Router } from "express";
import { FieldValue } from "firebase-admin/firestore";
import { hodApprovalWarnings, resolveHodHospital } from "../services/hodClaimChecks.ts";
import { findExistingHospitalTeam, identityFromUser, hospitalKey, hospitalLockDocIds, conflictingLockEntries, liveSameNameTeams, legacyNameRecordsExist } from "../services/hospitalTeamMatch.ts";
import { randomBytes, createHash } from "crypto";
import { adminAuth, db, PROJECT_ID, FIRESTORE_DATABASE_ID } from "../../src/lib/firebase-admin.ts";
import { requireAuth, type AuthRequest } from "../../src/middleware/auth.ts";
import { runRotaPreview, runRotaPublish } from "../services/rotaPublish.ts";
import { computeDutyBoard, checkOverride } from "../services/dutyBoard.ts";
import { checkBedCapacity } from "../services/bedCapacity.ts";
import { buildRotaEvents, approvalEvent, saveEvents, cleanPrefs, DEFAULT_PREFS, joinRequestEvents } from "../services/teamNotify.ts";

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token.trim()).digest("hex");
}

async function getDocWithRestFallback(collectionPath: string, docId: string, authHeader?: string): Promise<{ exists: boolean; data?: any }> {
  try {
    const snap = await db.collection(collectionPath).doc(docId).get();
    return { exists: snap.exists, data: snap.data() };
  } catch (err: any) {
    if (authHeader) {
      try {
        const restUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/${collectionPath}/${encodeURIComponent(docId)}`;
        const res = await fetch(restUrl, { headers: { Authorization: authHeader } });
        if (res.status === 404) return { exists: false };
        if (res.ok) {
          const docJson: any = await res.json();
          const data: Record<string, any> = {};
          if (docJson.fields) {
            for (const [key, valObj] of Object.entries<any>(docJson.fields)) {
              if (valObj.stringValue !== undefined) data[key] = valObj.stringValue;
              else if (valObj.booleanValue !== undefined) data[key] = valObj.booleanValue;
              else if (valObj.integerValue !== undefined) data[key] = Number(valObj.integerValue);
              else if (valObj.doubleValue !== undefined) data[key] = Number(valObj.doubleValue);
              else if (valObj.nullValue !== undefined) data[key] = null;
              else data[key] = valObj;
            }
          }
          return { exists: true, data };
        }
      } catch (restErr: any) {
        console.warn(`REST fallback read failed for ${collectionPath}/${docId}:`, restErr.message);
      }
    }
    throw err;
  }
}

const router = Router();
/**
 * ErMate Teams launch (Nov 2026): a team created in the app, and members its lead approves, work at once.
 * The institution badge is separate: verificationStatus stays "unverified" until a platform admin verifies it.
 * Set to false to go back to "unverified until a platform admin verifies".
 */
const AUTO_VERIFY_SELF_SERVE_TEAMS = true;

import { PLATFORM_ADMIN_EMAIL, isVerifiedPlatformAdmin } from "../services/platformAdmin.ts";

const EXACT_ADMIN_ROLES = new Set([
  "hod",
  "hod / department lead",
  "hod / shift lead"
]);

const INVITE_ALLOWED_ROLES = new Set([
  "resident",
  "consultant",
  "senior consultant",
  "em resident",
  "em intern",
  "em_physician",
  "emergency physician",
  "nurse",
  "doctor",
  "fellow",
  "medical_officer",
  "medical officer",
  "scribe specialist",
  // Teams audit M5: roles offered by the Team page dropdowns (src/lib/teamRoles.ts) that were missing.
  "senior resident",
  "staff nurse",
  "clinical pharmacist",
  "hod",
  "hod / department lead",
  "hod / shift lead",
  "emt",
  "other",
  // Step 1 Team fix (2 Dec 2026): designations offered at signup, so a join request keeps them
  // instead of being silently turned into "resident".
  "postgraduate resident",
  "nursing in-charge",
  "paramedic",
  "other healthcare staff"
]);

function isExactHospitalAdminRole(role?: string): boolean {
  if (!role) return false;
  return EXACT_ADMIN_ROLES.has(role.trim().toLowerCase());
}

/**
 * One active-status check for every team action. Saved data holds several spellings
 * ("active", "Active", "Active (Joined)", "active (joined)"...). Comparing to a single spelling
 * left "Active (Joined)" members unable to leave, be removed or change role, and let them
 * create or join a second team, overwriting the membership they already had.
 */
function isActiveStatus(status: unknown): boolean {
  const s = String(status || "").trim().toLowerCase();
  return s === "active" || s === "active (joined)";
}

function isVerifiedHod(member: any): boolean {
  if (!member) return false;
  return (
    isActiveStatus(member.status) &&
    member.membershipVerified === true &&
    isExactHospitalAdminRole(member.role) &&
    !!member.hospitalId
  );
}

function isTeamAdmin(member: any): boolean {
  if (!member) return false;
  const status = String(member.status || "").trim().toLowerCase();
  if (status !== "active" && status !== "active (joined)") return false;
  if (member.isTeamAdmin === true || member.teamRole === "admin" || member.isAdmin === true) {
    return true;
  }
  // Backward compatibility: existing active verified HODs are also team admins
  if (member.membershipVerified === true && isExactHospitalAdminRole(member.role)) {
    return true;
  }
  return false;
}

/**
 * Step 2 Team fix (2 Dec 2026) — one rule for taking Team Admin away.
 * isTeamAdmin() above accepts four signals (isTeamAdmin, teamRole "admin", legacy isAdmin,
 * verified HOD designation). Taking admin away must clear all the flags, and an HOD keeps admin
 * because HOD means Team Admin (Neeraj, 20 Nov 2026) — the designation must change first.
 */
const ADMIN_FLAGS_OFF = { isTeamAdmin: false, teamRole: "member", isAdmin: false };
const ADMIN_FLAGS_ON = { isTeamAdmin: true, teamRole: "admin" };
const HOD_KEEPS_ADMIN_MSG =
  "An HOD is always a Team Admin. Change their designation from HOD first, then remove admin.";

/**
 * TEAM-A08 (15 Dec 2026): ONE count for every "last Team Admin" check (change admin, change role,
 * remove member, leave). Looks at records filed by hospitalId AND by teamId, and counts only OTHER
 * members who are active AND approved (membershipVerified) — an unapproved admin flag never counts.
 * Call inside a transaction, before any write.
 */
async function countOtherVerifiedInTx(tx: any, teamId: string, excludeUid: string): Promise<{ otherAdmins: number; otherActive: number }> {
  if (!teamId) throw new Error("Team not found for this member.");
  const byHospitalId = await tx.get(db.collection("team_members").where("hospitalId", "==", teamId));
  const byTeamId = await tx.get(db.collection("team_members").where("teamId", "==", teamId));
  const seen = new Set<string>();
  let otherAdmins = 0;
  let otherActive = 0;
  for (const d of [...byHospitalId.docs, ...byTeamId.docs]) {
    if (seen.has(d.id)) continue;
    seen.add(d.id);
    if (d.id === excludeUid) continue;
    const m = d.data();
    if (!isActiveStatus(m?.status) || m?.membershipVerified !== true) continue;
    // Fail closed: a record whose hospitalId and teamId disagree, or that belongs to another team,
    // is never counted as a replacement.
    const hid = String(m?.hospitalId || "").trim();
    const tid = String(m?.teamId || "").trim();
    if ((hid && tid && hid !== tid) || memberTeamId(m) !== teamId) continue;
    otherActive++;
    if (isTeamAdmin(m)) otherAdmins++;
  }
  return { otherAdmins, otherActive };
}

/** Throws unless at least one OTHER active, approved Team Admin exists in the team. Call inside a transaction, before any write. */
async function assertAnotherAdminInTx(tx: any, teamId: string, excludeUid: string): Promise<void> {
  const { otherAdmins } = await countOtherVerifiedInTx(tx, teamId, excludeUid);
  if (otherAdmins === 0) {
    throw new Error("Cannot remove the only Team Admin. Appoint another Team Admin first.");
  }
}

/**
 * PAY-TEAM-10 (2 Dec 2026): a doctor's OWN ₹300 seat must survive leaving / removal. Seats bought before
 * users.selfSeatUntil existed live only on team_members (teamPlanSource "self"). Returns the users patch
 * that keeps the later of the two dates (idempotent), or null. Call with data read in the same transaction.
 */
function keepOwnSeatPatch(member: any, user: any): { selfSeatUntil: string } | null {
  if (member?.teamPlanSource !== "self") return null;
  const seat = Date.parse(String(member?.teamPlanUntil || ""));
  if (!Number.isFinite(seat) || seat <= Date.now()) return null;
  const onUser = Date.parse(String(user?.selfSeatUntil || ""));
  if (Number.isFinite(onUser) && onUser >= seat) return null;
  return { selfSeatUntil: new Date(seat).toISOString() };
}

// TEAM-A01 (16 Dec 2026): the same verified check as the admin portal — owner email, email verified by
// Firebase, and the ADMIN_UIDS allowlist when set. An unverified account with the owner's email is NOT admin.
function isPlatformAdminReq(req: AuthRequest): boolean {
  return isVerifiedPlatformAdmin(req.user as any);
}

function nowIso(): string {
  return new Date().toISOString();
}

// ── Team invite link (D3, 15 Dec 2026) ──────────────────────────────────────
// One stable link per team, like a WhatsApp community link: it works until a Team Admin taps
// Regenerate or Revoke. Admin approval of every join request stays the safety gate.
// The raw token is kept ONLY in team_invite_links/{teamId}, a server-only collection (no client rule
// matches it, so browsers can neither read nor write it). teamInvites keeps the hashed record as before.
const TEAM_LINK_COLLECTION = "team_invite_links";
/** Personal (one-email) invites still expire: 7 days. */
const PERSONAL_INVITE_HOURS = 168;

/**
 * TEAM-A03 (15 Dec 2026): re-read the caller's own membership INSIDE the transaction and confirm
 * they are an active, approved Team Admin of exactly this team. Throws (http 403) otherwise.
 * Platform admin skips this check.
 */
async function assertTeamAdminOfInTx(tx: any, uid: string, teamId: string, isPlatformAdmin: boolean, action: string): Promise<void> {
  if (isPlatformAdmin) return;
  const snap = await tx.get(db.collection("team_members").doc(uid));
  const m = snap.exists ? snap.data() || {} : null;
  if (!m || !isTeamAdmin(m) || m.membershipVerified !== true || !teamId || memberTeamId(m) !== teamId) {
    throw Object.assign(new Error(`Only Team Admins of this team can ${action}.`), { http: 403 });
  }
}

/**
 * TEAM-A10 (15 Dec 2026): the team's active cases, read INSIDE the transaction, so a patient admitted to a
 * high bed while capacity is being lowered makes the transaction retry and see that bed.
 * Only hospital-workspace cases with this team id (old name-only cases are A07 and are not counted).
 */
async function readActiveTeamCasesInTx(tx: any, teamId: string, legacyHospitalNames: string[] | string = []): Promise<any[]> {
  // Every case not yet Discharged (Active or Triage — including dispositioned / boarding patients).
  // The bed check (occupiesBed) then drops archived ones, exactly like the bed allocator.
  const notDischarged = async (q: any) => {
    try { return await tx.get(q.where("status", "in", ["Active", "Triage"])); }
    catch { return await tx.get(q); } // fallback if the combined query is not available — filtered later
  };
  const modern = await notDischarged(db.collection("cases").where("hospitalId", "==", teamId));
  const out = modern.docs.map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
  // TEAM-A21 / A07: old cases saved before team ids are linked only by hospital NAME. Count those too,
  // so a legacy patient's bed is protected. (If another hospital shares the name this only makes the
  // check stricter — it can refuse a reduction, never allow an unsafe one.)
  // TEAM-A21 (16 Dec 2026): every name the team's members can open old cases by (the same aliases the
  // rules accept: hospitalName / hospital / legacyHospitalNames), not just the team's hospital name.
  const names = [...new Set((Array.isArray(legacyHospitalNames) ? legacyHospitalNames : [legacyHospitalNames])
    .map((n) => String(n || "").trim()).filter(Boolean))];
  // TEAM-A21 (16 Dec 2026): every alias is checked — no cap, so no name is ever skipped silently.
  for (const name of names) {
    const legacy = await notDischarged(db.collection("cases").where("hospital", "==", name));
    for (const d of legacy.docs) {
      const x = d.data() || {};
      if (!x.workspaceType && !out.some((c: any) => c.id === d.id)) out.push({ id: d.id, ...x });
    }
  }
  return out;
}

/** TEAM-A21: the hospital NAMES a team's active members can open old (name-only) cases by. Read in the transaction. */
async function teamLegacyHospitalNamesInTx(tx: any, teamId: string, extra: unknown[] = []): Promise<string[]> {
  const names = new Set<string>(extra.map((n) => String(n || "").trim()).filter(Boolean));
  const byHospital = await tx.get(db.collection("team_members").where("hospitalId", "==", teamId));
  const byTeam = await tx.get(db.collection("team_members").where("teamId", "==", teamId));
  const seen = new Set<string>();
  for (const d of [...byHospital.docs, ...byTeam.docs]) {
    if (seen.has(d.id)) continue;
    seen.add(d.id);
    const m = d.data() || {};
    if (!isActiveStatus(m.status) || m.membershipVerified !== true || memberTeamId(m) !== teamId) continue;
    for (const n of [m.hospitalName, m.hospital, ...(Array.isArray(m.legacyHospitalNames) ? m.legacyHospitalNames : [])]) {
      const v = String(n || "").trim();
      if (v && v !== teamId) names.add(v);
    }
  }
  return [...names];
}

/**
 * TEAM-A03 (15 Dec 2026): a reusable team link (no email) is usable only while it is the team's
 * CURRENT link. A link replaced by "New link" (or left over from an old race) is refused even if its
 * own record still looks valid. Legacy links made before 15 Dec (they carry a 6-hour expiry) still
 * work until they expire, but only while the team has no newer current link.
 * Personal one-email invites are not affected.
 */
function teamLinkIsCurrent(invite: any, inviteDocId: string, rawToken: string, team: any | null): boolean {
  if (!invite || invite.invitedEmail) return true;
  const current = String(team?.activeInviteTokenHash || "");
  const legacyRaw = String(team?.activeInviteToken || "");
  if (current) return current === String(invite.tokenHash || inviteDocId);
  if (legacyRaw) return legacyRaw === rawToken;
  // TEAM-A18 (15 Dec 2026): after a Team Admin revoked the team link there is NO usable team link —
  // an older, still-unexpired link must not come back to life.
  if (team?.inviteLinkRevokedAt) return false;
  return !!invite.expiresAt; // no current link recorded and never revoked: only time-limited legacy links
}
const SUPERSEDED_LINK_MSG = "This invite link has been replaced by a newer one. Ask your Team Admin for the current link.";

function inviteIsUsable(d: any): boolean {
  if (!d || d.revoked) return false;
  if (d.expiresAt && new Date(d.expiresAt) <= new Date()) return false;
  if (typeof d.maxUses === "number" && (d.usedCount || 0) >= d.maxUses) return false;
  return true;
}

// ── GET /invite-preview/:token ───────────────────────────────────────────────
router.get("/invite-preview/:token", async (req, res) => {
  try {
    const { token } = req.params;
    if (!token) return res.status(400).json({ error: "Token is required." });

    const cleanToken = String(token).trim();
    const tokenHash = hashInviteToken(cleanToken);
    let inviteDoc = await db.collection("teamInvites").doc(tokenHash).get();
    if (!inviteDoc.exists) {
      inviteDoc = await db.collection("teamInvites").doc(cleanToken).get();
    }
    if (!inviteDoc.exists) {
      return res.status(404).json({ error: "Invite not found or expired." });
    }

    const data = inviteDoc.data()!;
    if (data.revoked) {
      return res.status(400).json({ error: "Invite has been revoked." });
    }
    if (data.expiresAt && new Date(data.expiresAt) <= new Date()) {
      return res.status(400).json({ error: "Invite has expired." });
    }
    if (typeof data.maxUses === "number" && (data.usedCount || 0) >= data.maxUses) {
      return res.status(400).json({ error: "Invite usage limit exceeded." });
    }
    // TEAM-A03: a replaced team link is not shown as joinable.
    {
      const previewTeamId = String(data.teamId || data.hospitalId || "");
      const teamSnapPv = previewTeamId ? await db.collection("teams").doc(previewTeamId).get() : null;
      if (!teamLinkIsCurrent(data, inviteDoc.id, cleanToken, teamSnapPv?.exists ? teamSnapPv.data() : null)) {
        return res.status(400).json({ error: SUPERSEDED_LINK_MSG });
      }
    }

    // Join screen card (4 Dec 2026): like a group invite — name, how many members, who runs it, link limits.
    const teamId = String(data.teamId || data.hospitalId || "");
    let memberCount = 0, adminName = "";
    try {
      const ms = teamId ? await db.collection("team_members").where("hospitalId", "==", teamId).get() : null;
      for (const d of ms?.docs || []) {
        const m = d.data();
        if (!isActiveStatus(m.status) || m.membershipVerified !== true) continue;
        memberCount++;
        if (!adminName && isTeamAdmin(m)) adminName = String(m.name || "").slice(0, 80);
      }
    } catch { /* card still shows without counts */ }
    return res.json({
      valid: true,
      teamId,
      teamName: data.teamName || data.hospitalName || "",
      hospitalName: data.hospitalName || "",
      department: data.department || "Emergency Medicine",
      role: data.role || "resident",
      expiresAt: data.expiresAt,
      usesLeft: typeof data.maxUses === "number" ? Math.max(0, data.maxUses - (data.usedCount || 0)) : null,
      emailOnly: !!data.invitedEmail,
      memberCount,
      adminName,
    });
  } catch (error: any) {
    console.error("Error previewing invite:", error);
    return res.status(400).json({ error: error.message || "Failed to load invite preview." });
  }
});

// All subsequent routes require authentication
router.use(requireAuth);

router.post("/create-invite", async (req: AuthRequest, res) => {
  try {
    const { invitedEmail, role, maxUses, expiresHours, hospitalId, hospitalName, noCreateAfterRevoke } = req.body || {};
    const uid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);

    let callerHospitalId = "";
    let callerHospitalName = "";
    let callerTeamName = "";
    let callerDepartment = "Emergency Medicine";

    if (!isAdmin) {
      const callerSnap = await getDocWithRestFallback("team_members", uid, req.headers.authorization);
      if (!callerSnap.exists) {
        return res.status(403).json({ error: "Only Team Admins can create invites." });
      }
      const caller = callerSnap.data!;
      if (!hasTeamAdminAuthority(caller) || caller.membershipVerified !== true) {
        return res.status(403).json({ error: "Only Team Admins can create invites." });
      }
      callerHospitalId = memberTeamId(caller); // canonical team id (teamId, else hospitalId)
      callerHospitalName = caller.hospitalName || caller.hospital || "";
      callerTeamName = caller.teamName || callerHospitalName;
      callerDepartment = caller.department || "Emergency Medicine";
    } else {
      const requestedHospitalId = String(hospitalId || "").trim();
      const requestedHospitalName = String(hospitalName || "").trim();

      if (!requestedHospitalId || !requestedHospitalName) {
        return res.status(400).json({
          error: "Platform admin invites require both hospitalId and hospitalName."
        });
      }

      callerHospitalId = requestedHospitalId;
      callerHospitalName = requestedHospitalName;
      callerTeamName = requestedHospitalName;
    }

    let targetRole = "resident";
    if (role) {
      const normRole = String(role).trim().toLowerCase();
      if (!INVITE_ALLOWED_ROLES.has(normRole)) {
        return res.status(400).json({
          error: `Role "${role}" is not permitted for invitation.`
        });
      }
      targetRole = normRole;
    }

    // D3 (15 Dec 2026): the team link (no email) is reused until Regenerate / Revoke, so opening the
    // Team tab no longer makes a new link each time. Personal one-email invites stay single-person, 7 days.
    // TEAM-A03 / A05 (15 Dec 2026): read-the-current-link and create-a-new-one happen in ONE transaction
    // (two admins at the same moment get the same link), and the invite, team record, link record and
    // audit entry are written together or not at all.
    const isTeamLink = !invitedEmail;
    const invitedEmailClean = invitedEmail ? String(invitedEmail).trim().toLowerCase() : null;
    const teamRef = db.collection("teams").doc(callerHospitalId);
    const linkRef = db.collection(TEAM_LINK_COLLECTION).doc(callerHospitalId);

    const result = await db.runTransaction(async (tx) => {
      // TEAM-A03: permission re-checked inside the transaction.
      await assertTeamAdminOfInTx(tx, uid, callerHospitalId, isAdmin, "create invites");
      if (isTeamLink) {
        const linkSnap = await tx.get(linkRef);
        const teamSnap = await tx.get(teamRef);
        const team = teamSnap.exists ? teamSnap.data() || {} : null;
        const existingToken = linkSnap.exists ? String(linkSnap.data()?.token || "") : "";
        if (existingToken) {
          const exHash = hashInviteToken(existingToken);
          const exSnap = await tx.get(db.collection("teamInvites").doc(exHash));
          if (exSnap.exists && inviteIsUsable(exSnap.data()) && teamLinkIsCurrent(exSnap.data(), exHash, existingToken, team)) {
            const ex = exSnap.data() || {};
            return {
              token: existingToken,
              expiresAt: ex.expiresAt || null,
              role: ex.role || targetRole,
              hospitalName: ex.hospitalName || callerHospitalName,
              teamName: ex.teamName || callerTeamName,
              reused: true
            };
          }
        }
        // After an explicit Revoke, opening the Team screen must NOT quietly make a new link.
        // The app asks with noCreateAfterRevoke; only "New link" (regenerate) makes one.
        if (noCreateAfterRevoke === true && team?.inviteLinkRevokedAt) {
          return { token: null, expiresAt: null, role: targetRole, hospitalName: callerHospitalName, teamName: callerTeamName, reused: false, revoked: true };
        }
      }

      const token = `inv_${randomBytes(16).toString("hex")}`;
      const tokenHash = hashInviteToken(token);
      const expiresAt = isTeamLink ? null : new Date(Date.now() + PERSONAL_INVITE_HOURS * 3600000).toISOString();
      const uses = !isTeamLink && typeof maxUses === "number" && maxUses > 0 ? maxUses : null;
      const now = nowIso();

      // Requirement G.2: hashed token in teamInvites; the raw team-link token only in the server-only link record.
      tx.set(db.collection("teamInvites").doc(tokenHash), {
        id: tokenHash,
        tokenHash,
        teamId: callerHospitalId,
        hospitalId: callerHospitalId,
        hospitalName: callerHospitalName,
        teamName: callerTeamName,
        department: callerDepartment,
        role: targetRole,
        invitedEmail: invitedEmailClean,
        maxUses: uses,
        usedCount: 0,
        revoked: false,
        isReusable: true,
        expiresAt,
        createdAt: now,
        createdByUid: uid,
        createdByPlatformAdmin: isAdmin
      });
      if (isTeamLink) {
        // TEAM-A18: a new team link also clears any old raw-token field and the "revoked" marker.
        tx.set(teamRef, { activeInviteToken: null, activeInviteTokenHash: tokenHash, activeInviteExpiresAt: expiresAt, inviteLinkRevokedAt: null, updatedAt: now }, { merge: true });
        tx.set(linkRef, { teamId: callerHospitalId, token, tokenHash, createdAt: now, createdByUid: uid });
      }
      // Security requirement: Never place raw invitation tokens in audit logs!
      const auditRef = db.collection("teamAuditLog").doc();
      tx.set(auditRef, {
        id: auditRef.id,
        eventType: "TEAM_INVITE_CREATED",
        actorUid: uid,
        actorEmail: (req.user?.email || "").trim().toLowerCase(),
        actorType: isAdmin ? "platform_admin" : "team_admin",
        hospitalId: callerHospitalId,
        hospitalName: callerHospitalName,
        targetEmail: invitedEmailClean,
        targetRole: targetRole,
        expiresAt,
        createdAt: now
      });
      return { token, expiresAt, role: targetRole, hospitalName: callerHospitalName, teamName: callerTeamName, reused: false };
    });

    return res.json({ success: true, ...result });
  } catch (error: any) {
    if (error?.http) return res.status(error.http).json({ error: error.message });
    console.error("Error creating invite:", error);
    return res.status(400).json({ error: error.message || "Failed to create invite." });
  }
});

// ── POST /revoke-invite ─────────────────────────────────────────────────────
router.post("/revoke-invite", async (req: AuthRequest, res) => {
  try {
    const { token } = req.body || {};
    const uid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);

    if (!token) {
      return res.status(400).json({ error: "Token is required." });
    }

    const rawToken = String(token).trim();
    const tokenHash = hashInviteToken(rawToken);
    let inviteRef = db.collection("teamInvites").doc(tokenHash);
    let inviteSnap = await inviteRef.get();
    if (!inviteSnap.exists) {
      inviteRef = db.collection("teamInvites").doc(rawToken);
      inviteSnap = await inviteRef.get();
    }
    if (!inviteSnap.exists) {
      return res.status(404).json({ error: "Invitation not found." });
    }

    const invite = inviteSnap.data()!;
    if (!isAdmin) {
      const callerSnap = await getDocWithRestFallback("team_members", uid, req.headers.authorization);
      if (!callerSnap.exists) {
        return res.status(403).json({ error: "Only Team Admins can revoke invites." });
      }
      const caller = callerSnap.data!;
      if (!hasTeamAdminAuthority(caller) || caller.membershipVerified !== true || memberTeamId(caller) !== String(invite.teamId || invite.hospitalId || "")) {
        return res.status(403).json({ error: "You are not authorized to revoke invites for this team." });
      }
    }

    // TEAM-A04 (15 Dec 2026): revoking a personal one-email invite never touches the team link.
    // The team record and the server link record are cleared only when THIS is the current team link.
    // TEAM-A03: everything (revoke + team record + link record + audit) in one transaction.
    const revokedHash = String(invite.tokenHash || inviteRef.id);
    await db.runTransaction(async (tx) => {
      const teamId = String(invite.teamId || invite.hospitalId || "");
      // TEAM-A03: permission re-checked inside the transaction.
      await assertTeamAdminOfInTx(tx, uid, teamId, isAdmin, "revoke invites");
      const teamRef = teamId ? db.collection("teams").doc(teamId) : null;
      const linkRef = teamId ? db.collection(TEAM_LINK_COLLECTION).doc(teamId) : null;
      const teamSnap = teamRef ? await tx.get(teamRef) : null;
      const linkSnap = linkRef ? await tx.get(linkRef) : null;
      const now = nowIso();

      tx.update(inviteRef, { revoked: true, revokedAt: now, revokedByUid: uid });

      const team = teamSnap?.exists ? teamSnap.data() || {} : null;
      const isCurrentTeamLink = !!team && (
        String(team.activeInviteTokenHash || "") === revokedHash ||
        (!!team.activeInviteToken && String(team.activeInviteToken) === rawToken)
      );
      if (teamRef && isCurrentTeamLink) {
        // inviteLinkRevokedAt: the admin chose to have no link; the Team screen will not make one by itself.
        tx.set(teamRef, { activeInviteToken: null, activeInviteTokenHash: null, activeInviteExpiresAt: null, inviteLinkRevokedAt: now, updatedAt: now }, { merge: true });
      }
      if (linkRef && linkSnap?.exists && String(linkSnap.data()?.tokenHash || "") === revokedHash) {
        tx.delete(linkRef);
      }
      const auditRef = db.collection("teamAuditLog").doc();
      tx.set(auditRef, {
        id: auditRef.id,
        eventType: "TEAM_INVITE_REVOKED",
        actorUid: uid,
        actorEmail: (req.user?.email || "").trim().toLowerCase(),
        hospitalId: invite.hospitalId,
        teamLink: isCurrentTeamLink,
        createdAt: now
      });
    });

    return res.json({ success: true, message: "Invitation link revoked successfully." });
  } catch (error: any) {
    if (error?.http) return res.status(error.http).json({ error: error.message });
    console.error("Error revoking invite:", error);
    return res.status(400).json({ error: error.message || "Failed to revoke invitation." });
  }
});

// ── POST /regenerate-invite ─────────────────────────────────────────────────
router.post("/regenerate-invite", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);
    const { hospitalId, role } = req.body || {};

    let callerHospitalId = "";
    let callerHospitalName = "";
    let callerTeamName = "";
    let callerDepartment = "Emergency Medicine";

    if (!isAdmin) {
      const callerSnap = await getDocWithRestFallback("team_members", uid, req.headers.authorization);
      if (!callerSnap.exists) {
        return res.status(403).json({ error: "Only Team Admins can regenerate invites." });
      }
      const caller = callerSnap.data!;
      if (!hasTeamAdminAuthority(caller) || caller.membershipVerified !== true) {
        return res.status(403).json({ error: "Only Team Admins can regenerate invites." });
      }
      callerHospitalId = memberTeamId(caller);
      callerHospitalName = caller.hospitalName || caller.hospital || "";
      callerTeamName = caller.teamName || callerHospitalName;
      callerDepartment = caller.department || "Emergency Medicine";
    } else {
      callerHospitalId = String(hospitalId || "").trim();
      if (!callerHospitalId) {
        return res.status(400).json({ error: "hospitalId is required." });
      }
      const teamSnap = await db.collection("teams").doc(callerHospitalId).get();
      if (teamSnap.exists) {
        const tData = teamSnap.data()!;
        callerHospitalName = tData.hospitalName || callerHospitalId;
        callerTeamName = tData.teamName || callerHospitalName;
        callerDepartment = tData.department || "Emergency Medicine";
      } else {
        callerHospitalName = callerHospitalId;
        callerTeamName = callerHospitalId;
      }
    }

    if (!callerHospitalId) {
      return res.status(400).json({ error: "Could not resolve team ID for invitation regeneration." });
    }

    // TEAM-A03 (15 Dec 2026): revoke the old link(s) and make the new one in ONE transaction,
    // so two admins tapping "New link" together can never leave two working links.
    // New team link (D3): valid until the next Regenerate or Revoke.
    const teamRef = db.collection("teams").doc(callerHospitalId);
    const linkRef = db.collection(TEAM_LINK_COLLECTION).doc(callerHospitalId);
    const token = `inv_${randomBytes(16).toString("hex")}`;
    const tokenHash = hashInviteToken(token);
    const expiresAt: string | null = null;

    await db.runTransaction(async (tx) => {
      // TEAM-A03: permission re-checked inside the transaction.
      await assertTeamAdminOfInTx(tx, uid, callerHospitalId, isAdmin, "make a new invite link");
      const teamSnap = await tx.get(teamRef);
      const linkSnap = await tx.get(linkRef);
      const oldIds = new Set<string>();
      if (teamSnap.exists) {
        const t = teamSnap.data() || {};
        if (t.activeInviteTokenHash) oldIds.add(String(t.activeInviteTokenHash));
        if (t.activeInviteToken) oldIds.add(String(t.activeInviteToken));
      }
      if (linkSnap.exists && linkSnap.data()?.tokenHash) oldIds.add(String(linkSnap.data()!.tokenHash));
      const oldRefs = [...oldIds].map((id) => db.collection("teamInvites").doc(id));
      const oldSnaps = await Promise.all(oldRefs.map((r) => tx.get(r)));

      const now = nowIso();
      oldSnaps.forEach((snap, i) => {
        if (snap.exists && snap.data()?.revoked !== true) {
          tx.update(oldRefs[i], { revoked: true, revokedAt: now, revokedByUid: uid });
        }
      });

      // Requirement G.2: hashed token in teamInvites; the raw token only in the server-only link record.
      tx.set(db.collection("teamInvites").doc(tokenHash), {
        id: tokenHash,
        tokenHash,
        teamId: callerHospitalId,
        hospitalId: callerHospitalId,
        hospitalName: callerHospitalName,
        teamName: callerTeamName,
        department: callerDepartment,
        role: role || "resident",
        maxUses: null,
        usedCount: 0,
        revoked: false,
        isReusable: true,
        expiresAt,
        createdAt: now,
        createdByUid: uid,
        createdByPlatformAdmin: isAdmin
      });
      tx.set(teamRef, { activeInviteToken: null, activeInviteTokenHash: tokenHash, activeInviteExpiresAt: expiresAt, inviteLinkRevokedAt: null, updatedAt: now }, { merge: true });
      tx.set(linkRef, { teamId: callerHospitalId, token, tokenHash, createdAt: now, createdByUid: uid });

      // Security: Never place raw token in audit log
      const auditRef = db.collection("teamAuditLog").doc();
      tx.set(auditRef, {
        id: auditRef.id,
        eventType: "TEAM_INVITE_REGENERATED",
        actorUid: uid,
        actorEmail: (req.user?.email || "").trim().toLowerCase(),
        actorType: isAdmin ? "platform_admin" : "team_admin",
        hospitalId: callerHospitalId,
        revokedCount: oldSnaps.filter((x) => x.exists).length,
        expiresAt,
        createdAt: now
      });
    });

    return res.json({
      success: true,
      token,
      expiresAt,
      hospitalName: callerHospitalName,
      teamName: callerTeamName,
      message: "New invitation link generated successfully."
    });
  } catch (error: any) {
    if (error?.http) return res.status(error.http).json({ error: error.message });
    console.error("Error regenerating invite:", error);
    return res.status(400).json({ error: error.message || "Failed to regenerate invitation." });
  }
});

// ── POST /accept-invite ─────────────────────────────────────────────────────
// TEAM-04 (2 Dec 2026): ONE invitation check for both /accept-invite and /request-join with a token
// (expiry, revocation, email restriction, verified email, max uses, creator authority, use counted
// in a transaction). Admin approval is still always required.
router.post("/accept-invite", (req: AuthRequest, res) => handleAcceptInvite(req, res));

/**
 * Join screen (4 Dec 2026): the signed-in doctor's standing for an invite link, by TEAM ID — never by
 * hospital name. none | pending_here | member_here | pending_other | member_other.
 */
router.get("/join-status/:token", async (req: AuthRequest, res) => {
  try {
    const raw = String(req.params.token || "").trim();
    let inv = await db.collection("teamInvites").doc(hashInviteToken(raw)).get();
    if (!inv.exists) inv = await db.collection("teamInvites").doc(raw).get();
    if (!inv.exists) return res.status(404).json({ error: "Invite not found." });
    const d = inv.data()!;
    const inviteTeam = String(d.teamId || d.hospitalId || "");
    const me = await db.collection("team_members").doc(req.user!.uid).get();
    const m = me.exists ? me.data()! : null;
    const myTeam = m ? memberTeamId(m) : ""; // TEAM-A19
    const myTeamName = m ? String(m.teamName || m.hospitalName || m.hospital || "") : "";
    let status = "none";
    if (m && isActiveStatus(m.status) && m.membershipVerified === true) status = myTeam === inviteTeam ? "member_here" : "member_other";
    else if (m && m.status === "pending_approval") status = myTeam === inviteTeam ? "pending_here" : "pending_other";
    return res.json({ status, myTeamName, requestedRole: m?.status === "pending_approval" ? String(m.role || "") : "" });
  } catch (error: any) {
    console.error("Error checking join status:", error);
    return res.status(500).json({ error: "Could not check your team status." });
  }
});

/** Join request alert (4 Dec 2026): tell every active, verified Team Admin / HOD. Never blocks the request. */
async function notifyAdminsOfJoinRequest(teamId: string, teamName: string, applicant: { uid: string; name: string; role: string }) {
  try {
    if (!teamId) return;
    const snap = await db.collection("team_members").where("hospitalId", "==", teamId).get();
    const admins = snap.docs.filter((d) => { const m = d.data(); return isActiveStatus(m.status) && m.membershipVerified === true && isTeamAdmin(m); }).map((d) => d.id);
    if (admins.length) await saveEvents(db, joinRequestEvents(admins, teamId, teamName || "your team", applicant, nowIso()));
  } catch (e) { console.error("Join request notification failed:", e); }
}

async function handleAcceptInvite(req: AuthRequest, res: any) {
  try {
    const { token } = req.body || {};
    const uid = req.user!.uid;
    const userEmail = (req.user!.email || "").trim().toLowerCase();

    if (!token) return res.status(400).json({ error: "Invite token is required." });

    const rawToken = String(token).trim();
    const tokenHash = hashInviteToken(rawToken);
    let inviteRef = db.collection("teamInvites").doc(tokenHash);
    let inviteSnap = await inviteRef.get();
    if (!inviteSnap.exists) {
      inviteRef = db.collection("teamInvites").doc(rawToken);
      inviteSnap = await inviteRef.get();
    }

    if (!inviteSnap.exists) {
      return res.status(400).json({ error: "Invalid invite token." });
    }

    const invite = inviteSnap.data()!;

    if (invite.revoked) {
      return res.status(400).json({ error: "This invite has been revoked." });
    }
    if (invite.expiresAt && new Date(invite.expiresAt) <= new Date()) {
      return res.status(400).json({ error: "This invite has expired." });
    }
    if (typeof invite.maxUses === "number" && (invite.usedCount || 0) >= invite.maxUses) {
      return res.status(400).json({ error: "This invite has exceeded its maximum allowed uses." });
    }

   if (invite.invitedEmail) {
  const targetEmail =
    String(invite.invitedEmail)
      .trim()
      .toLowerCase();

  /*
   * Email-restricted hospital invitations require
   * proof that the authenticated Firebase email
   * has actually been verified.
   *
   * This does NOT block normal ErMate login for
   * legacy/unverified independent users.
   */
  if (req.user!.email_verified !== true) {
    return res.status(403).json({
      error:
        "Please verify your email address before accepting this department invitation."
    });
  }

  if (targetEmail !== userEmail) {
    return res.status(400).json({
      error:
        "This invite is restricted to a different email address."
    });
  }
}

    // Provenance verification
    if (invite.createdByPlatformAdmin === true) {
      if (!invite.createdByUid) {
        return res.status(400).json({ error: "Platform admin invite missing creator UID." });
      }
      try {
        const creatorAuth = await adminAuth.getUser(invite.createdByUid);
        const creatorEmail = (creatorAuth.email || "").trim().toLowerCase();
        // TEAM-A01: the creator must still pass the full platform-admin check (verified email, allowlist).
        if (creatorAuth.uid !== invite.createdByUid || creatorEmail !== PLATFORM_ADMIN_EMAIL
          || !isVerifiedPlatformAdmin({ uid: creatorAuth.uid, email: creatorEmail, email_verified: creatorAuth.emailVerified === true })) {
          return res.status(400).json({ error: "Invite creator is not the configured platform admin." });
        }
      } catch (authErr: any) {
        return res.status(400).json({ error: "Invite creator is not the configured platform admin." });
      }
    } else {
      if (!invite.createdByUid) {
        return res.status(400).json({ error: "Invite creator UID is missing." });
      }
      const creatorSnap = await db.collection("team_members").doc(invite.createdByUid).get();
      if (!creatorSnap.exists) {
        return res.status(400).json({ error: "Invite creator membership not found." });
      }
      const creator = creatorSnap.data()!;
      const creatorStatus = String(creator.status || "").trim().toLowerCase();
      if (creatorStatus !== "active" && creatorStatus !== "active (joined)") {
        return res.status(400).json({ error: "Invite creator is not active." });
      }
      if (!hasTeamAdminAuthority(creator)) {
        return res.status(400).json({ error: "Invite creator does not have Team Admin role." });
      }
      const creatorTeamId = memberTeamId(creator); // TEAM-A19
      if (!creatorTeamId || creatorTeamId !== invite.hospitalId) {
        return res.status(400).json({ error: "Invite creator does not belong to the invited team." });
      }
    }

    let joinInfo: { teamId: string; teamName: string; name: string; role: string } | null = null;
    let outcome: "requested" | "already_pending" | "already_member" = "requested";
    await db.runTransaction(async (tx) => {
      const invTx = await tx.get(inviteRef);
      if (!invTx.exists) throw new Error("Invite does not exist.");
      const currentInv = invTx.data()!;
      if (currentInv.revoked) throw new Error("Invite was revoked.");
      if (currentInv.expiresAt && new Date(currentInv.expiresAt) <= new Date()) throw new Error("Invite expired.");
      if (typeof currentInv.maxUses === "number" && (currentInv.usedCount || 0) >= currentInv.maxUses) {
        throw new Error("Invite usage limit reached.");
      }
      // TEAM-A03: a replaced team link cannot be used, even if its own record still looks valid.
      if (!currentInv.invitedEmail) {
        const invTeamId = String(currentInv.teamId || currentInv.hospitalId || "");
        const invTeamSnap = invTeamId ? await tx.get(db.collection("teams").doc(invTeamId)) : null;
        if (!teamLinkIsCurrent(currentInv, inviteRef.id, rawToken, invTeamSnap?.exists ? invTeamSnap.data() : null)) {
          throw new Error(SUPERSEDED_LINK_MSG);
        }
      }

      if (currentInv.invitedEmail) {
        const currentTargetEmail = String(currentInv.invitedEmail).trim().toLowerCase();
        if (req.user!.email_verified !== true) {
          throw new Error("Please verify your email address before accepting this department invitation.");
        }
        if (currentTargetEmail !== userEmail) {
          throw new Error("This invite is restricted to a different email address.");
        }
      }

      // Designation: an email-restricted invite keeps the role the admin chose. A general team link
      // keeps the doctor's own designation as a request; the admin still picks the role on approval.
      const inviteRole = String(currentInv.role || "resident").trim().toLowerCase();
      const askedRole = String(req.body?.role || "").trim().toLowerCase();
      const normalizedInviteRole =
        !currentInv.invitedEmail && askedRole && INVITE_ALLOWED_ROLES.has(askedRole) ? askedRole : inviteRole;

      const memberRef = db.collection("team_members").doc(uid);
      const existingMemberSnap = await tx.get(memberRef);

      if (existingMemberSnap.exists) {
        const existingMember = existingMemberSnap.data()!;
        const existingTeam = memberTeamId(existingMember); // TEAM-A19
        const thisTeam = String(currentInv.teamId || currentInv.hospitalId || "");
        if (isActiveStatus(existingMember.status)) {
       if (existingTeam === thisTeam) {

  if (existingMember.membershipVerified !== true) {
    throw new Error(
      "Your existing membership requires verification. Contact your Team Admin."
    );
  }

  outcome = "already_member";
  return;
}   
          throw Object.assign(new Error(`You are already in ${existingMember.teamName || existingMember.hospitalName || "another team"}. Leave that team first to join this one.`), { code: "MEMBER_OTHER" });
        }
        if (existingMember.status === "pending_approval") {
          // JOIN fix (4 Dec 2026): before, a pending request for a DIFFERENT team returned "success" and
          // nothing was created here — the admin never saw the doctor.
          if (existingTeam === thisTeam) { outcome = "already_pending"; return; }
          throw Object.assign(new Error(`You already asked to join ${existingMember.teamName || existingMember.hospitalName || "another team"}. Cancel that request first.`), { code: "PENDING_OTHER", otherTeam: String(existingMember.teamName || existingMember.hospitalName || "") });
        }

        const historyRef = memberRef.collection("history").doc();
        tx.set(historyRef, {
          ...existingMember,
          archivedAt: nowIso(),
          archivedReason: "replaced_by_invite"
        });
      }

      tx.update(inviteRef, {
        usedCount: (currentInv.usedCount || 0) + 1,
        lastUsedAt: nowIso(),
        updatedAt: nowIso()
      });

      // Opening/accepting link sets status to pending_approval. Admin approval required!
      tx.set(memberRef, {
        id: uid,
        uid: uid,
        email: userEmail,
        name: req.user!.name || userEmail.split("@")[0],
        teamId: currentInv.teamId || currentInv.hospitalId,
        hospitalId: currentInv.hospitalId,
        hospitalName: currentInv.hospitalName || "",
        hospital: currentInv.hospitalName || "",
        teamName: currentInv.teamName || currentInv.hospitalName || "",
        department: currentInv.department || "Emergency Medicine",
        role: normalizedInviteRole,
        isTeamAdmin: false,
        teamRole: "member",
        status: "pending_approval",
        requestProvenance: "authenticated_join_request",
        membershipVerified: false,
        requestedAt: nowIso(),
        updatedAt: nowIso(),
        inviteTokenHash: hashInviteToken(String(token).trim()),
        invitedByUid: currentInv.createdByUid || null
      });
      joinInfo = {
        teamId: String(currentInv.hospitalId || currentInv.teamId || ""),
        teamName: String(currentInv.teamName || currentInv.hospitalName || ""),
        name: String(req.user!.name || userEmail.split("@")[0]),
        role: normalizedInviteRole,
      };

      // Never elevate subscription automatically upon accepting invitation
      const acceptanceAuditRef = db.collection("teamAuditLog").doc();
      tx.set(acceptanceAuditRef, {
        id: acceptanceAuditRef.id,
        eventType: "TEAM_JOIN_REQUESTED",
        actorUid: uid,
        actorEmail: userEmail,
        actorType: "applicant",
        hospitalId: currentInv.hospitalId,
        hospitalName: currentInv.hospitalName || "",
        targetUid: uid,
        targetEmail: userEmail,
        targetRole: normalizedInviteRole,
        invitedByUid: currentInv.createdByUid || null,
        membershipVerified: false,
        createdAt: nowIso()
      });
    });

    const ji = joinInfo as { teamId: string; teamName: string; name: string; role: string } | null;
    if (ji) await notifyAdminsOfJoinRequest(ji.teamId, ji.teamName, { uid, name: ji.name, role: ji.role });

    // the doctor's membership record as now saved — the join screen shows success only from this
    const saved = await db.collection("team_members").doc(uid).get();
    const sm = saved.exists ? saved.data()! : {};
    return res.json({
      success: true,
      outcome,
      message: (outcome as string) === "already_member" ? "You are already in this team." : "Join request submitted. Waiting for Admin approval.",
      status: String(sm.status || ""),
      teamId: String(sm.teamId || sm.hospitalId || ""),
      teamName: String(sm.teamName || sm.hospitalName || ""),
    });
  } catch (error: any) {
    console.error("Error accepting invite:", error?.code || "", error?.message || error);
    const code = error?.code === "PENDING_OTHER" || error?.code === "MEMBER_OTHER" ? error.code : undefined;
    return res.status(code ? 409 : 400).json({ error: error.message || "Failed to submit join request.", code, otherTeam: error?.otherTeam });
  }
}

// ── POST /request-join ───────────────────────────────────────────────────────
router.post("/request-join", async (req: AuthRequest, res) => {
  try {
    const { hospitalId, hospitalName, role, token } = req.body || {};
    const uid = req.user!.uid;
    const email = (req.user!.email || "").trim().toLowerCase();

    // TEAM-04: a pasted invitation link goes through the full invitation check.
    if (token) {
      return handleAcceptInvite(req, res);
    }

    let requestedHospitalId = String(hospitalId || "").trim();
    let requestedHospitalName = String(hospitalName || "").trim();
    let requestedTeamName = requestedHospitalName;
    let requestedDepartment = "Emergency Medicine";

    if (token) {
      const cleanToken = String(token).trim();
      const tokenHash = hashInviteToken(cleanToken);
      let inviteSnap = await db.collection("teamInvites").doc(tokenHash).get();
      if (!inviteSnap.exists) {
        inviteSnap = await db.collection("teamInvites").doc(cleanToken).get();
      }
      if (!inviteSnap.exists) {
        return res.status(400).json({ error: "Invalid or expired invitation token." });
      }
      const invite = inviteSnap.data()!;
      if (invite.revoked) return res.status(400).json({ error: "Invitation was revoked." });
      if (invite.expiresAt && new Date(invite.expiresAt) <= new Date()) {
        return res.status(400).json({ error: "Invitation has expired." });
      }
      requestedHospitalId = invite.hospitalId;
      requestedHospitalName = invite.hospitalName || "";
      requestedTeamName = invite.teamName || invite.hospitalName || "";
      requestedDepartment = invite.department || "Emergency Medicine";
    } else if (requestedHospitalId) {
      // Request to join a team found for the doctor's hospital (no link). The team must exist;
      // its own names are used, never the ones sent by the app. The team's admin still approves.
      const teamSnap = await db.collection("teams").doc(requestedHospitalId).get();
      if (!teamSnap.exists) {
        return res.status(404).json({ error: "That team was not found." });
      }
      const team = teamSnap.data()!;
      requestedHospitalName = String(team.hospitalName || "");
      requestedTeamName = String(team.teamName || team.hospitalName || "");
      requestedDepartment = String(team.department || "Emergency Medicine");
    }

    if (!requestedHospitalId) {
      return res.status(400).json({
        error: "Hospital ID or invitation token is required."
      });
    }

    const memberRef = db.collection("team_members").doc(uid);
    // TEAM-A06 (15 Dec 2026): set when this doctor is already waiting for THIS team (nothing new written).
    let alreadyPendingHere = false;

    let safeRole = "resident";
    if (role) {
      const normRole = String(role).trim().toLowerCase();
      if (INVITE_ALLOWED_ROLES.has(normRole)) {
        safeRole = normRole;
      }
    }

    await db.runTransaction(async (tx) => {
      const currentSnap = await tx.get(memberRef);

      if (currentSnap.exists) {
        const current = currentSnap.data()!;

        if (isActiveStatus(current.status)) {
          throw new Error(
            "You already have an active verified hospital membership. Leave your current team first."
          );
        }

        if (current.status === "pending_approval") {
          // TEAM-A06: waiting for this same team → say so, change nothing, notify nobody.
          // Waiting for ANOTHER team → refuse clearly (cancel that request first), like the invite-link path.
          if (memberTeamId(current) === requestedHospitalId) {
            alreadyPendingHere = true;
            return;
          }
          const otherTeam = String(current.teamName || current.hospitalName || "another team");
          throw Object.assign(
            new Error(`You already asked to join ${otherTeam}. Cancel that request first.`),
            { code: "PENDING_OTHER", otherTeam }
          );
        }

        const historyRef = memberRef.collection("history").doc();
        tx.set(historyRef, {
          ...current,
          archivedAt: nowIso(),
          archivedReason: "replaced_by_join_request"
        });
      }

      tx.set(memberRef, {
        id: uid,
        uid: uid,
        email,
        name: req.user!.name || email.split("@")[0],
        teamId: requestedHospitalId,
        hospitalId: requestedHospitalId,
        hospitalName: requestedHospitalName,
        hospital: requestedHospitalName,
        teamName: requestedTeamName,
        department: requestedDepartment,
        role: safeRole,
        isTeamAdmin: false,
        teamRole: "member",
        status: "pending_approval",
        requestProvenance: "authenticated_join_request",
        membershipVerified: false,
        requestedAt: nowIso(),
        updatedAt: nowIso()
      });
  /*
 * Security audit:
 * Record the authenticated clinician's department
 * join request in the SAME transaction.
 */
const joinAuditRef =
  db.collection("teamAuditLog").doc();

tx.set(
  joinAuditRef,
  {
    id: joinAuditRef.id,

    eventType:
      "TEAM_JOIN_REQUESTED",

    actorUid:
      uid,

    actorEmail:
      email,

    actorType:
      "applicant",

    hospitalId:
      requestedHospitalId,

    hospitalName:
      requestedHospitalName,

    targetUid:
      uid,

    targetEmail:
      email,

    targetRole:
      safeRole,

    requestProvenance:
      "authenticated_join_request",

    membershipVerified:
      false,

    previousMembershipArchived:
      currentSnap.exists,

    createdAt:
      nowIso()
  }
);
});
    if (alreadyPendingHere) {
      return res.json({ success: true, outcome: "already_pending", status: "pending_approval", teamId: requestedHospitalId, teamName: requestedTeamName || requestedHospitalName, message: "Your request is already waiting for the Team Admin." });
    }
    // Only a genuinely new request reaches the admins.
    await notifyAdminsOfJoinRequest(requestedHospitalId, requestedTeamName || requestedHospitalName, { uid, name: String(req.user!.name || email.split("@")[0]), role: String(safeRole || "") });
    return res.json({ success: true, outcome: "requested", status: "pending_approval", teamId: requestedHospitalId, teamName: requestedTeamName || requestedHospitalName });
  } catch (error: any) {
    console.error("Error requesting to join:", error?.code || "", error?.message || error);
    const code = error?.code === "PENDING_OTHER" ? error.code : undefined;
    return res.status(code ? 409 : 400).json({ error: error.message || "Failed to submit join request.", code, otherTeam: error?.otherTeam });
  }
});
// ── POST /cancel-request ────────────────────────────────────────────────────
router.post("/cancel-request", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const memberRef = db.collection("team_members").doc(uid);

    await db.runTransaction(async (tx) => {
      const memberSnap = await tx.get(memberRef);

      if (!memberSnap.exists) {
        throw new Error("No pending join request found.");
      }

      const member = memberSnap.data()!;

      if (
        member.status !== "pending_approval" ||
        member.requestProvenance !== "authenticated_join_request" ||
        member.membershipVerified === true
      ) {
        throw new Error(
          "No pending join request is available to cancel."
        );
      }

      if (
        member.uid !== uid ||
        memberSnap.id !== uid
      ) {
        throw new Error(
          "Membership identity does not match the authenticated user."
        );
      }

      tx.update(memberRef, {
        status: "cancelled",
        cancelledAt: nowIso(),
        cancelledByUid: uid,
        updatedAt: nowIso()
      });
      /*
 * Security audit:
 * Record cancellation of the clinician's pending
 * department join request in the SAME transaction.
 */
const cancelAuditRef =
  db.collection("teamAuditLog").doc();

tx.set(
  cancelAuditRef,
  {
    id: cancelAuditRef.id,

    eventType:
      "TEAM_JOIN_REQUEST_CANCELLED",

    actorUid:
      uid,

    actorEmail:
      (req.user?.email || member.email || "")
        .trim()
        .toLowerCase(),

    actorType:
      "applicant",

    hospitalId:
      member.hospitalId || "",

    hospitalName:
      member.hospitalName ||
      member.hospital ||
      "",

    targetUid:
      uid,

    targetEmail:
      (member.email || req.user?.email || "")
        .trim()
        .toLowerCase(),

    targetRole:
      member.role || "",

    previousStatus:
      "pending_approval",

    newStatus:
      "cancelled",

    requestProvenance:
      member.requestProvenance ||
      "authenticated_join_request",

    membershipVerified:
      false,

    createdAt:
      nowIso()
  }
);
    });

    return res.json({ success: true });
  } catch (error: any) {
    console.error("Error cancelling join request:", error);

    return res.status(400).json({
      error:
        error.message ||
        "Failed to cancel join request."
    });
  }
});
// ── POST /approve-member ────────────────────────────────────────────────────
router.post("/approve-member", async (req: AuthRequest, res) => {
  try {
    const {
      memberId,
      hospitalId,
      hospitalName
    } = req.body || {};

    const callerUid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);

    if (!memberId) {
      return res.status(400).json({
        error: "memberId is required."
      });
    }

    if (callerUid === String(memberId)) {
      return res.status(400).json({
        error: "Applicants cannot approve their own request."
      });
    }

    // Platform admin must explicitly choose the hospital.
    // Never trust the applicant's requested hospital as platform authority.
    const requestedHospitalId =
      isAdmin ? String(hospitalId || "").trim() : "";

    const requestedHospitalName =
      isAdmin ? String(hospitalName || "").trim() : "";

    if (
      isAdmin &&
      (!requestedHospitalId || !requestedHospitalName)
    ) {
      return res.status(400).json({
        error:
          "Platform admin approval requires both hospitalId and hospitalName."
      });
    }

    const targetRef =
      db.collection("team_members").doc(String(memberId));

    // Initial validation before Firebase Auth lookup.
    const targetSnap = await targetRef.get();

    if (!targetSnap.exists) {
      return res.status(404).json({
        error: "Member not found."
      });
    }

    const target = targetSnap.data()!;

    if (target.status !== "pending_approval") {
      return res.status(400).json({
        error: "Member is not pending approval."
      });
    }

    if (
      target.requestProvenance !==
      "authenticated_join_request"
    ) {
      return res.status(400).json({
        error: "Invalid request provenance."
      });
    }

    if (target.membershipVerified === true) {
      return res.status(400).json({
        error: "Member is already verified."
      });
    }

    if (
      String(memberId) !== target.uid ||
      targetRef.id !== target.uid
    ) {
      return res.status(400).json({
        error:
          "Target document ID does not match target.uid."
      });
    }

    // Verify applicant identity against Firebase Auth.
    let authUser: any;

    try {
      authUser = await adminAuth.getUser(target.uid);
    } catch (e: any) {
      return res.status(400).json({
        error:
          `Applicant does not exist in Firebase Auth: ${e.message}`
      });
    }

    if (
      !authUser ||
      authUser.uid !== target.uid
    ) {
      return res.status(400).json({
        error:
          "Target UID does not match Firebase Auth UID."
      });
    }

    const authEmail =
      (authUser.email || "")
        .trim()
        .toLowerCase();

    const targetEmail =
      (target.email || "")
        .trim()
        .toLowerCase();

    if (
      !authEmail ||
      authEmail !== targetEmail
    ) {
      return res.status(400).json({
        error:
          "Target email does not match Firebase Auth email."
      });
    }

    /*
     * Final authorization and activation happen transactionally.
     *
     * This prevents a join request, caller role, hospital,
     * membership state, or verification state from changing
     * between the earlier checks and activation.
     */
    await db.runTransaction(async (tx) => {
      const latestTargetSnap =
        await tx.get(targetRef);

      if (!latestTargetSnap.exists) {
        throw new Error(
          "Member request no longer exists."
        );
      }

      const latestTarget =
        latestTargetSnap.data()!;

      if (
        latestTarget.status !== "pending_approval" ||
        latestTarget.requestProvenance !==
          "authenticated_join_request" ||
        latestTarget.membershipVerified === true
      ) {
        throw new Error(
          "Member request is no longer eligible for approval."
        );
      }

      if (
        latestTarget.uid !== String(memberId) ||
        latestTargetSnap.id !== String(memberId)
      ) {
        throw new Error(
          "Target membership identity is invalid."
        );
      }

      const latestTargetEmail =
        String(latestTarget.email || "")
          .trim()
          .toLowerCase();

      if (
        !latestTargetEmail ||
        latestTargetEmail !== authEmail
      ) {
        throw new Error(
          "Target email no longer matches Firebase Auth email."
        );
      }

      let finalHospitalId = "";
      let finalHospitalName = "";
      let finalHospital = "";
      let finalLegacyHospitalNames: string[] = [];

      if (isAdmin) {
        /*
         * Platform admin authority comes from the explicit
         * hospital selected by the platform admin.
         *
         * Do NOT use the applicant's hospitalId/hospitalName.
         */
        finalHospitalId =
          requestedHospitalId;

        finalHospitalName =
          requestedHospitalName;

        finalHospital =
          requestedHospitalName;

        finalLegacyHospitalNames = [];
      } else {
        /*
         * Normal approval requires the caller's canonical
         * team_members/{uid} document to still be an active,
         * verified HOD at transaction time.
         */
        const callerRef =
          db.collection("team_members").doc(callerUid);

        const callerSnap =
          await tx.get(callerRef);

        if (!callerSnap.exists) {
          throw new Error(
            "Only Team Admins can approve members."
          );
        }

        const caller =
          callerSnap.data()!;

        if (!hasTeamAdminAuthority(caller)) {
          throw new Error(
            "Only Team Admins can approve members."
          );
        }

        const callerTeamId = memberTeamId(caller); // TEAM-A19: conflicting ids → "" → refused
        const targetTeamId = memberTeamId(latestTarget);
        if (
          !callerTeamId ||
          callerTeamId !== targetTeamId
        ) {
          throw new Error(
            "Target member is not in your team."
          );
        }

        finalHospitalId =
          callerTeamId;

        finalHospitalName =
          caller.hospitalName ||
          caller.hospital ||
          "";

        finalHospital =
          caller.hospital ||
          caller.hospitalName ||
          "";

        finalLegacyHospitalNames =
          Array.isArray(caller.legacyHospitalNames)
            ? caller.legacyHospitalNames
            : [];
      }

      // TEAM-13 (2 Dec 2026): validate the approved designation and never fall back to Resident.
      // HOD means Team Admin, so an approved HOD gets consistent admin flags.
      const approvedRole = String(req.body.role || latestTarget.role || "").trim().slice(0, 100);
      if (!approvedRole) {
        throw new Error("Choose a designation before approving.");
      }
      const requestedRole = String(latestTarget.role || "").trim();
      if (!INVITE_ALLOWED_ROLES.has(approvedRole.toLowerCase()) && approvedRole !== requestedRole) {
        throw new Error(`"${approvedRole}" is not a designation ErMate supports. Choose one from the list.`);
      }
      const isAppointedAdmin =
        req.body.isTeamAdmin === true || req.body.teamRole === "admin" || isExactHospitalAdminRole(approvedRole);

      // Check if the team is institutionally verified
      let isInstVerified = false;
      const teamSnap = await tx.get(db.collection("teams").doc(finalHospitalId));
      if (teamSnap.exists && teamSnap.data()?.verificationStatus === "verified") {
        isInstVerified = true;
      }

      // ₹300 team plan (2 Dec 2026): a member approved while the admin's team plan is paid is
      // covered straight away; the seat is counted from the team's next monthly payment.
      const teamPlanSnap = await tx.get(db.collection("team_plans").doc(finalHospitalId));
      const teamPaidUntil = teamPlanSnap.exists ? String(teamPlanSnap.data()?.paidUntil || "") : "";
      const teamPlanLive = !!teamPaidUntil && Date.parse(teamPaidUntil) > Date.now();

      const userRef =
        db.collection("users").doc(latestTarget.uid);

      tx.update(targetRef, {
        status: "active",
       membershipVerified: isInstVerified || AUTO_VERIFY_SELF_SERVE_TEAMS,
        verificationStatus: isInstVerified ? "verified" : "unverified",
        role: approvedRole,
        isTeamAdmin: isAppointedAdmin,
        teamRole: isAppointedAdmin ? "admin" : "member",
        teamId: finalHospitalId,
        hospitalId: finalHospitalId,
        hospitalName: finalHospitalName,
        hospital: finalHospital,
        legacyHospitalNames:
          finalLegacyHospitalNames,

        approvedAt: nowIso(),
        approvedByUid: callerUid,
        ...(teamPlanLive ? { teamPlanUntil: teamPaidUntil, teamPlanSource: "team" } : {}),
        updatedAt: nowIso()
      });

      tx.set(
        userRef,
        {
          hospital: finalHospital,
          hospitalId: finalHospitalId,
          hospitalName: finalHospitalName,
          teamId: finalHospitalId,
          role: approvedRole,
          isTeamAdmin: isAppointedAdmin,
          teamRole: isAppointedAdmin ? "admin" : "member",
          updatedAt: nowIso()
        },
        { merge: true }
      );
      /*
 * Security audit:
 * Record successful department membership approval
 * in the SAME transaction as membership activation.
 */
const approvalAuditRef =
  db.collection("teamAuditLog").doc();

tx.set(
  approvalAuditRef,
  {
    id: approvalAuditRef.id,

    eventType:
      "TEAM_MEMBER_APPROVED",

    actorUid:
      callerUid,

    actorEmail:
      (req.user?.email || "")
        .trim()
        .toLowerCase(),

    actorType:
      isAdmin
        ? "platform_admin"
        : "hospital_hod",

    hospitalId:
      finalHospitalId,

    hospitalName:
      finalHospitalName,

    targetUid:
      latestTarget.uid,

    targetEmail:
      String(latestTarget.email || "")
        .trim()
        .toLowerCase(),

    targetRole:
      latestTarget.role || "",

    previousStatus:
      "pending_approval",

    newStatus:
      "active",

    requestProvenance:
      latestTarget.requestProvenance ||
      "authenticated_join_request",

    membershipVerified:
      true,

    approvedByUid:
      callerUid,

    createdAt:
      nowIso()
  }
);
    });

    // Part 2B: tell the approved doctor (saved notification; never blocks the approval).
    try {
      const ev = approvalEvent(String(memberId), String(hospitalId || ""), String(hospitalName || "Your team"), nowIso());
      if (ev.teamId) await saveEvents(db, [ev]);
    } catch (e) { console.error("Approval notification failed:", e); }

    return res.json({
      success: true
    });
  } catch (error: any) {
    console.error(
      "Error approving member:",
      error
    );

    const message =
      error.message ||
      "Failed to approve member.";

    const status =
      message.includes(
        "Only active verified HODs"
      ) ||
      message.includes(
        "not in your hospital"
      ) ||
      message.includes("Only Team Admins") ||
      message.includes("not in your team")
        ? 403
        : message.includes(
            "no longer exists"
          )
          ? 404
          : 400;

    return res.status(status).json({
      error: message
    });
  }
});
// ── POST /update-role ───────────────────────────────────────────────────────
router.post("/update-role", async (req: AuthRequest, res) => {
  try {
    const { memberId, role } = req.body || {};
    const callerUid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);

    if (!memberId) {
      return res.status(400).json({
        error: "memberId is required."
      });
    }

    if (!role) {
      return res.status(400).json({
        error: "role is required."
      });
    }

    if (String(memberId) === callerUid) {
      return res.status(400).json({
        error: "You cannot change your own role."
      });
    }

    const normalizedRole =
      String(role).trim().toLowerCase();

    if (!INVITE_ALLOWED_ROLES.has(normalizedRole)) {
      return res.status(400).json({
        error: "Invalid clinical role."
      });
    }

    const targetRef =
      db.collection("team_members").doc(String(memberId));

    const userRef =
      db.collection("users").doc(String(memberId));

    const logRef =
      db.collection("roleChangeLog").doc();

    await db.runTransaction(async (tx) => {
      const targetSnap = await tx.get(targetRef);

      if (!targetSnap.exists) {
        throw new Error("Target member not found.");
      }

      const target = targetSnap.data()!;

      if (
        target.uid !== String(memberId) ||
        targetSnap.id !== String(memberId)
      ) {
        throw new Error(
          "Target membership identity is invalid."
        );
      }

      if (!isActiveStatus(target.status)) {
        throw new Error(
          "Only active members can have their role changed."
        );
      }

      let caller: any = null;

      if (!isAdmin) {
        const callerRef =
          db.collection("team_members").doc(callerUid);

        const callerSnap = await tx.get(callerRef);

        if (!callerSnap.exists) {
          throw new Error(
            "Only Team Admins can change roles."
          );
        }

        caller = callerSnap.data()!;

        if (!hasTeamAdminAuthority(caller)) {
          throw new Error(
            "Only Team Admins can change roles."
          );
        }

        const callerTeamId = memberTeamId(caller); // TEAM-A19: conflicting ids → "" → refused
        const targetTeamId = memberTeamId(target);
        if (
          !callerTeamId ||
          callerTeamId !== targetTeamId
        ) {
          throw new Error(
            "Target member is not in your team."
          );
        }
      }

      const previousRole =
        String(target.role || "").trim().toLowerCase();

      // A Team Admin may make a member HOD (Neeraj, 20 Nov 2026). HOD means team admin.
      const makesHod = isExactHospitalAdminRole(normalizedRole);
      // Changing the role away from HOD can also take away admin power (when it came only from the role).
      // makesHod now stores isTeamAdmin: true on the member, so the flag alone can no longer tell "admin because
      // HOD" from "admin by choice". Moving a member off HOD, without an explicit isTeamAdmin in the request,
      // therefore removes the admin power it gave (the last-admin guard below still protects the only admin).
      const leavesHod =
        !!normalizedRole && !makesHod && isExactHospitalAdminRole(previousRole) && req.body.isTeamAdmin === undefined;
      // TEAM-06: an HOD cannot be made a non-admin while staying HOD.
      if (req.body.isTeamAdmin === false && makesHod) {
        throw new Error(HOD_KEEPS_ADMIN_MSG);
      }
      const losesAdmin =
        isTeamAdmin(target) && (req.body.isTeamAdmin === false || leavesHod);

      // TEAM-07: last-admin check and the write happen in this same transaction.
      if (losesAdmin) {
        await assertAnotherAdminInTx(tx, memberTeamId(target), targetRef.id);
      }

      const updates: any = {
        updatedAt: nowIso()
      };

      if (normalizedRole) {
        updates.role = normalizedRole;
      }

      // TEAM-06: taking admin away clears every admin flag, including the legacy isAdmin.
      if (req.body.isTeamAdmin === true) {
        Object.assign(updates, ADMIN_FLAGS_ON);
      } else if (req.body.isTeamAdmin === false) {
        Object.assign(updates, ADMIN_FLAGS_OFF);
      } else if (makesHod) {
        Object.assign(updates, ADMIN_FLAGS_ON);
      } else if (leavesHod) {
        Object.assign(updates, ADMIN_FLAGS_OFF);
      }

      // Never report success while the member's real authority differs from what was asked.
      const adminAfter = isTeamAdmin({ ...target, ...updates });
      if (losesAdmin && adminAfter) {
        throw new Error("Admin could not be removed from this member. Please contact support.");
      }

      tx.update(targetRef, updates);
      if (updates.isTeamAdmin !== undefined) {
        tx.set(userRef, { isTeamAdmin: updates.isTeamAdmin, teamRole: updates.teamRole }, { merge: true });
      }

      if (normalizedRole) {
        tx.set(
          userRef,
          {
            role: normalizedRole
          },
          { merge: true }
        );
      }

      tx.set(logRef, {
        targetUid: String(memberId),
        targetEmail: target.email || "",
        hospitalId: target.hospitalId || "",
        previousRole,
        newRole: normalizedRole,
        changedByUid: callerUid,
        changedByPlatformAdmin: isAdmin,
        changedAt: nowIso()
      });
      /*
 * Uniform security audit:
 * Preserve the dedicated roleChangeLog above,
 * and also record the role change in teamAuditLog.
 */
const roleAuditRef =
  db.collection("teamAuditLog").doc();

tx.set(
  roleAuditRef,
  {
    id: roleAuditRef.id,

    eventType:
      "TEAM_MEMBER_ROLE_CHANGED",

    actorUid:
      callerUid,

    actorEmail:
      (req.user?.email || "")
        .trim()
        .toLowerCase(),

    actorType:
      isAdmin
        ? "platform_admin"
        : "hospital_hod",

    hospitalId:
      target.hospitalId || "",

    hospitalName:
      target.hospitalName ||
      target.hospital ||
      "",

    targetUid:
      String(memberId),

    targetEmail:
      String(target.email || "")
        .trim()
        .toLowerCase(),

    previousRole:
      previousRole,

    newRole:
      normalizedRole,

    membershipVerified:
      target.membershipVerified === true,

    status:
      target.status || "",

    changedByUid:
      callerUid,

    createdAt:
      nowIso()
  }
);
    });

    return res.json({ success: true });
  } catch (error: any) {
    console.error("Error updating member role:", error);

    const message =
      error.message || "Failed to update member role.";

    const status =
      message.includes("Only active verified HODs") ||
      message.includes("not in your hospital") ||
      message.includes("Only Team Admins") ||
      message.includes("not in your team") ||
      message.includes("platform administrator")
        ? 403
        : 400;

    return res.status(status).json({
      error: message
    });
  }
});
// ── POST /decline-member ────────────────────────────────────────────────────
router.post("/decline-member", async (req: AuthRequest, res) => {
  try {
    const { memberId } = req.body || {};
    const callerUid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);

    if (!memberId) return res.status(400).json({ error: "memberId is required." });

    const targetRef = db.collection("team_members").doc(String(memberId));
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) {
      return res.status(404).json({ error: "Member not found." });
    }

    const target = targetSnap.data()!;
    if (target.status !== "pending_approval") {
  return res.status(400).json({
    error: "Only pending join requests can be declined."
  });
}

if (
  target.requestProvenance !==
  "authenticated_join_request"
) {
  return res.status(400).json({
    error: "Invalid join request provenance."
  });
}

if (target.membershipVerified === true) {
  return res.status(400).json({
    error: "Verified active memberships cannot be declined."
  });
}

if (
  String(memberId) !== target.uid ||
  targetRef.id !== target.uid
) {
  return res.status(400).json({
    error: "Target document ID does not match target.uid."
  });
}

    if (!isAdmin) {
      const callerSnap = await db.collection("team_members").doc(callerUid).get();
      if (!callerSnap.exists) {
        return res.status(403).json({ error: "Only Team Admins can decline members." });
      }
      const caller = callerSnap.data()!;
      if (!hasTeamAdminAuthority(caller)) {
        return res.status(403).json({ error: "Only Team Admins can decline members." });
      }
      const callerTeamId = memberTeamId(caller); // TEAM-A19: conflicting ids → "" → refused
      const targetTeamId = memberTeamId(target);
      if (!callerTeamId || callerTeamId !== targetTeamId) {
        return res.status(403).json({ error: "Target member is not in your team." });
      }
    }

   await db.runTransaction(async (tx) => {
  const latestSnap = await tx.get(targetRef);

  if (!latestSnap.exists) {
    throw new Error("Member request no longer exists.");
  }

  const latest = latestSnap.data()!;
if (
  latest.status !== "pending_approval" ||
  latest.requestProvenance !== "authenticated_join_request" ||
  latest.membershipVerified === true
) {
    throw new Error(
      "Member request is no longer pending approval."
    );
  }

  tx.update(targetRef, {
    status: "rejected",
    declinedAt: nowIso(),
    declinedByUid: callerUid,
    updatedAt: nowIso()
  });
  /*
 * Security audit:
 * Record rejection of a pending department join
 * request in the SAME transaction.
 */
const declineAuditRef =
  db.collection("teamAuditLog").doc();

tx.set(
  declineAuditRef,
  {
    id: declineAuditRef.id,

    eventType:
      "TEAM_MEMBER_DECLINED",

    actorUid:
      callerUid,

    actorEmail:
      (req.user?.email || "")
        .trim()
        .toLowerCase(),

    actorType:
      isAdmin
        ? "platform_admin"
        : "hospital_hod",

    hospitalId:
      latest.hospitalId || "",

    hospitalName:
      latest.hospitalName ||
      latest.hospital ||
      "",

    targetUid:
      latest.uid,

    targetEmail:
      String(latest.email || "")
        .trim()
        .toLowerCase(),

    targetRole:
      latest.role || "",

    previousStatus:
      "pending_approval",

    newStatus:
      "rejected",

    requestProvenance:
      latest.requestProvenance ||
      "authenticated_join_request",

    membershipVerified:
      false,

    declinedByUid:
      callerUid,

    createdAt:
      nowIso()
  }
);
});
    return res.json({ success: true });
  } catch (error: any) {
    console.error("Error declining member:", error);
    return res.status(400).json({ error: error.message || "Failed to decline member." });
  }
});

// ── POST /remove-member ─────────────────────────────────────────────────────
// ── Role-change requests (Neeraj, 20 Nov 2026: the team's own admins approve them) ───
// A member asks for a new designation (including HOD). Admins of THAT team see and decide.
// Before this, requests were addressed to "the HOD" but Firestore rules let only the requester
// read them, so nobody could ever approve one.

async function loadActiveMember(uid: string): Promise<any | null> {
  const snap = await db.collection("team_members").doc(uid).get();
  if (!snap.exists) return null;
  const m = snap.data()!;
  return isActiveStatus(m.status) ? { ...m, id: snap.id } : null;
}

// TEAM-A19 (16 Dec 2026): when teamId and hospitalId BOTH exist and disagree, the record has no team at all
// ("" = refused everywhere it is used for authority) instead of silently trusting teamId. Same rule as
// firestore.rules teamIdsAgree() and src/lib/dutyTeamId.ts. Team Health lists such records to fix by hand.
const memberTeamId = (m: any) => {
  const tid = String(m?.teamId || "").trim();
  const hid = String(m?.hospitalId || "").trim();
  if (tid && hid && tid !== hid) return "";
  return tid || hid;
};

// TEAM-A01 (16 Dec 2026): Team Admin AUTHORITY, used for every admin-authorised action — not just an admin
// flag: the membership must be active AND approved (membershipVerified) AND point to one clear team (A19).
// isTeamAdmin() alone is kept only for reading flags (counts, flag clean-up, labels).
const hasTeamAdminAuthority = (m: any) => !!m && isTeamAdmin(m) && m.membershipVerified === true && memberTeamId(m) !== "";

// GET /role-requests → { mine, toReview, canReview }
router.get("/role-requests", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const me = await loadActiveMember(uid);
    const mineSnap = await db.collection("roleChangeRequests").where("requestedBy", "==", uid).get();
    const mine = mineSnap.docs
      .map(d => ({ id: d.id, ...(d.data() as any) }))
      .filter(r => r.status === "pending")
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0] || null;

    const canReview = !!me && hasTeamAdminAuthority(me) // TEAM-A01/A19: approved admin with one clear team;
    let toReview: any[] = [];
    if (canReview) {
      const teamId = memberTeamId(me);
      const snap = await db.collection("roleChangeRequests").where("teamId", "==", teamId).get();
      toReview = snap.docs
        .map(d => ({ id: d.id, ...(d.data() as any) }))
        .filter(r => r.status === "pending" && r.requestedBy !== uid)
        .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
    }
    // TEAM-02: the approved team designation, so the role-change card shows the right "Current".
    return res.json({ success: true, mine, toReview, canReview, inTeam: !!me, myRole: me ? String(me.role || "") : "" });
  } catch (error: any) {
    console.error("[Team] role-requests list failed:", error?.message || error);
    return res.status(500).json({ error: "Could not load role requests." });
  }
});

// POST /role-requests/create { requestedRole, reason }
router.post("/role-requests/create", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = (req.user!.email || "").trim().toLowerCase();
    const requestedRoleRaw = String(req.body?.requestedRole || "").trim();
    const reason = String(req.body?.reason || "").trim().slice(0, 1000);
    const requestedRole = requestedRoleRaw.toLowerCase();
    if (!INVITE_ALLOWED_ROLES.has(requestedRole)) {
      return res.status(400).json({ error: "Please choose a valid role." });
    }
    if (reason.length < 10) {
      return res.status(400).json({ error: "Please give a reason of at least 10 characters." });
    }
    const me = await loadActiveMember(uid);
    if (!me) {
      return res.status(400).json({ error: "Join or create a team first. Your team's admin approves role changes." });
    }
    if (String(me.role || "").trim().toLowerCase() === requestedRole) {
      return res.status(400).json({ error: "That is already your role." });
    }
    // TEAM-A19 (16 Dec 2026): a request must belong to ONE clear, approved team. A record with no team id, or
    // with teamId and hospitalId pointing to different teams, is refused (it would reach the wrong admins).
    const myTeamId = memberTeamId(me);
    if (!myTeamId || me.membershipVerified !== true) {
      return res.status(409).json({ code: "TEAM_ID_CONFLICT", error: "Your team record needs fixing before you can request a role change. Please contact ErMate support." });
    }

    // One pending request per doctor: an older pending one is replaced.
    const oldSnap = await db.collection("roleChangeRequests").where("requestedBy", "==", uid).get();
    const batch = db.batch();
    const now = nowIso();
    oldSnap.docs.filter(d => (d.data() as any).status === "pending").forEach(d =>
      batch.update(d.ref, { status: "cancelled", reviewedBy: "Replaced by a newer request", reviewedAt: now, updatedAt: now })
    );
    const ref = db.collection("roleChangeRequests").doc();
    batch.set(ref, {
      requestedBy: uid,
      requestedByName: me.name || req.user!.name || email,
      requestedByEmail: email,
      currentRole: me.role || "",
      requestedRole: requestedRoleRaw,
      reason,
      status: "pending",
      teamId: myTeamId,
      hospital: me.hospitalName || me.hospital || "",
      createdAt: now,
      updatedAt: now,
    });
    await batch.commit();
    return res.json({ success: true, id: ref.id });
  } catch (error: any) {
    console.error("[Team] role-request create failed:", error?.message || error);
    return res.status(500).json({ error: "Could not send the request." });
  }
});

// POST /role-requests/cancel { requestId } — the requester withdraws their own pending request.
router.post("/role-requests/cancel", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const ref = db.collection("roleChangeRequests").doc(String(req.body?.requestId || ""));
    const snap = await ref.get();
    if (!snap.exists || (snap.data() as any).requestedBy !== uid) {
      return res.status(404).json({ error: "Request not found." });
    }
    if ((snap.data() as any).status !== "pending") {
      return res.status(400).json({ error: "This request is no longer pending." });
    }
    await ref.update({ status: "cancelled", reviewedBy: "Cancelled by requester", reviewedAt: nowIso(), updatedAt: nowIso() });
    return res.json({ success: true });
  } catch (error: any) {
    return res.status(500).json({ error: "Could not cancel the request." });
  }
});

// POST /role-requests/decide { requestId, decision: "approve" | "reject" } — Team Admins of that team.
router.post("/role-requests/decide", async (req: AuthRequest, res) => {
  try {
    const callerUid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);
    const decision = String(req.body?.decision || "");
    if (decision !== "approve" && decision !== "reject") {
      return res.status(400).json({ error: "decision must be approve or reject." });
    }
    const reqRef = db.collection("roleChangeRequests").doc(String(req.body?.requestId || ""));
    const callerRef = db.collection("team_members").doc(callerUid);
    let result: { newRole?: string } = {};

    await db.runTransaction(async (tx) => {
      const reqSnap = await tx.get(reqRef);
      if (!reqSnap.exists) throw new Error("Request not found.");
      const r = reqSnap.data() as any;
      if (r.status !== "pending") throw new Error("This request is no longer pending.");
      if (r.requestedBy === callerUid) throw new Error("You cannot decide your own request.");
      // TEAM-A19: a request with no team id can never be matched to a team ("" === "" must not pass).
      if (!String(r.teamId || "").trim()) throw new Error("This request has no team. Ask the doctor to send it again.");

      const targetRef = db.collection("team_members").doc(String(r.requestedBy));
      const targetSnap = await tx.get(targetRef);
      const target = targetSnap.exists ? targetSnap.data()! : null;

      if (!isAdmin) {
        const callerSnap = await tx.get(callerRef);
        const caller = callerSnap.exists ? callerSnap.data()! : null;
        if (!caller || !hasTeamAdminAuthority(caller)) throw new Error("Only Team Admins can decide role requests.");
        if (memberTeamId(caller) !== String(r.teamId || "")) throw new Error("This request is not in your team.");
      }

      const now = nowIso();
      if (decision === "reject") {
        tx.update(reqRef, { status: "rejected", reviewedBy: req.user!.email || callerUid, reviewedByUid: callerUid, reviewedAt: now, updatedAt: now });
        return;
      }

      // Approve: the doctor must still be an active member of the same team.
      if (!target || !isActiveStatus(target.status) || memberTeamId(target) !== String(r.teamId || "")) {
        throw new Error("This doctor is no longer an active member of the team.");
      }
      const newRole = String(r.requestedRole || "").trim().toLowerCase();
      if (!INVITE_ALLOWED_ROLES.has(newRole)) throw new Error("Invalid clinical role.");
      const makesHod = isExactHospitalAdminRole(newRole);
      // TEAM-08 (2 Dec 2026): same rule as /update-role. Moving off HOD removes the admin power HOD
      // gave, protected by the last-admin check inside this transaction.
      const leavesHod = !makesHod && isExactHospitalAdminRole(String(target.role || ""));
      if (leavesHod && isTeamAdmin(target)) {
        await assertAnotherAdminInTx(tx, memberTeamId(target), targetRef.id);
      }
      const updates: any = { role: newRole, updatedAt: now };
      if (makesHod) Object.assign(updates, ADMIN_FLAGS_ON);
      else if (leavesHod) Object.assign(updates, ADMIN_FLAGS_OFF);
      tx.update(targetRef, updates);
      const userMirror: any = { role: newRole };
      if (updates.isTeamAdmin !== undefined) { userMirror.isTeamAdmin = updates.isTeamAdmin; userMirror.teamRole = updates.teamRole; }
      tx.set(db.collection("users").doc(String(r.requestedBy)), userMirror, { merge: true });
      tx.update(reqRef, { status: "approved", reviewedBy: req.user!.email || callerUid, reviewedByUid: callerUid, reviewedAt: now, updatedAt: now });
      const logRef = db.collection("roleChangeLog").doc();
      tx.set(logRef, {
        targetUid: String(r.requestedBy), targetEmail: target.email || "", hospitalId: target.hospitalId || "",
        previousRole: String(target.role || "").trim().toLowerCase(), newRole,
        changedByUid: callerUid, changedByPlatformAdmin: isAdmin, viaRoleRequest: reqRef.id, changedAt: now,
      });
      const auditRef = db.collection("teamAuditLog").doc();
      tx.set(auditRef, {
        id: auditRef.id, eventType: "TEAM_MEMBER_ROLE_CHANGED", actorUid: callerUid,
        actorEmail: (req.user?.email || "").trim().toLowerCase(), actorType: isAdmin ? "platform_admin" : "team_admin",
        hospitalId: target.hospitalId || "", targetUid: String(r.requestedBy), targetEmail: target.email || "",
        previousRole: String(target.role || "").trim().toLowerCase(), newRole, viaRoleRequest: reqRef.id, createdAt: now,
      });
      result = { newRole };
    });

    return res.json({ success: true, ...result });
  } catch (error: any) {
    const message = error?.message || "Could not decide the request.";
    const status = /Only Team Admins|not in your team|your own request/.test(message) ? 403
      : /not found/.test(message) ? 404 : 400;
    return res.status(status).json({ error: message });
  }
});

router.post("/remove-member", async (req: AuthRequest, res) => {
  try {
    const { memberId } = req.body || {};

    const callerUid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);

    if (!memberId) {
      return res.status(400).json({
        error: "memberId is required."
      });
    }

    const targetUid = String(memberId).trim();

    if (!targetUid) {
      return res.status(400).json({
        error: "Invalid memberId."
      });
    }

    if (targetUid === callerUid) {
      return res.status(400).json({
        error:
          "Use Leave Team to remove yourself."
      });
    }

    const targetRef =
      db.collection("team_members").doc(targetUid);

    const userRef =
      db.collection("users").doc(targetUid);

    await db.runTransaction(async (tx) => {
      /*
       * Canonical runtime membership only:
       * team_members/{firebaseAuthUid}
       *
       * Legacy mem-* documents are never trusted
       * for authorization or member removal.
       */
      const targetSnap =
        await tx.get(targetRef);

      if (!targetSnap.exists) {
        throw new Error(
          "Member not found."
        );
      }

      const target =
        targetSnap.data()!;

      if (
        target.uid !== targetUid ||
        targetSnap.id !== targetUid
      ) {
        throw new Error(
          "Target membership identity is invalid."
        );
      }

      /*
       * /remove-member is for an existing active team member.
       * Pending join requests must use /decline-member instead.
       */
      if (!isActiveStatus(target.status)) {
        throw new Error(
          "Only active members can be removed."
        );
      }

      if (!isAdmin) {
        const callerRef =
          db.collection("team_members").doc(callerUid);

        const callerSnap =
          await tx.get(callerRef);

        if (!callerSnap.exists) {
          throw new Error(
            "Only Team Admins can remove members."
          );
        }

        const caller =
          callerSnap.data()!;

        if (!hasTeamAdminAuthority(caller)) {
          throw new Error(
            "Only Team Admins can remove members."
          );
        }

        const callerTeamId = memberTeamId(caller); // TEAM-A19: conflicting ids → "" → refused
        const targetTeamId = memberTeamId(target);
        if (
          !callerTeamId ||
          callerTeamId !== targetTeamId
        ) {
          throw new Error(
            "Target member is not in your team."
          );
        }
      }

      /*
       * Never leave a team without an active Team Admin.
       */
      if (isTeamAdmin(target)) {
        // TEAM-A08: same verified count as every other last-admin check.
        const { otherAdmins } = await countOtherVerifiedInTx(tx, memberTeamId(target), targetUid);
        if (otherAdmins === 0) {
          throw new Error(
            "Cannot remove the only Team Admin of this team. Appoint another Team Admin first."
          );
        }
      }

      // PAY-TEAM-10: keep the doctor's own paid seat (read before any write).
      const removedUserSnap = await tx.get(userRef);
      const removedSeatPatch = keepOwnSeatPatch(target, removedUserSnap.exists ? removedUserSnap.data() : null);

      tx.update(targetRef, {
        status: "inactive",
        removedAt: nowIso(),
        removedByUid: callerUid,
        updatedAt: nowIso(),
        reason: "removed_from_team"
      });

      /*
       * Clear the team mirror on users/{uid}. Authority remains team_members/{uid}.
       * NEVER touch subscriptionTier here: the doctor's own paid plan (Individual Pro) is not
       * part of the team and must survive leaving or removal.
       * users.hospital (their workplace name) is kept so the mandatory profile stays complete.
       */
      tx.set(
        userRef,
        {
          hospitalId: "",
          teamId: "",
          isTeamAdmin: false,
          teamRole: "",
          isRotaManager: false,
          rotaManager: false,
          ...(removedSeatPatch || {}),
          updatedAt: nowIso()
        },
        { merge: true }
      );
      /*
 * Security audit:
 * Record removal of an active verified clinician
 * from the department in the SAME transaction.
 */
const removalAuditRef =
  db.collection("teamAuditLog").doc();

tx.set(
  removalAuditRef,
  {
    id: removalAuditRef.id,

    eventType:
      "TEAM_MEMBER_REMOVED",

    actorUid:
      callerUid,

    actorEmail:
      (req.user?.email || "")
        .trim()
        .toLowerCase(),

    actorType:
      isAdmin
        ? "platform_admin"
        : "hospital_hod",

    hospitalId:
      target.hospitalId || "",

    hospitalName:
      target.hospitalName ||
      target.hospital ||
      "",

    targetUid:
      targetUid,

    targetEmail:
      String(target.email || "")
        .trim()
        .toLowerCase(),

    targetRole:
      target.role || "",

    previousStatus:
      "active",

    newStatus:
      "inactive",

    membershipVerifiedAtRemoval:
      target.membershipVerified === true,

    reason:
      "removed_from_team",

    removedByUid:
      callerUid,

    createdAt:
      nowIso()
  }
);
    });

    return res.json({
      success: true
    });
  } catch (error: any) {
    console.error(
      "Error removing member:",
      error
    );

    const message =
      error.message ||
      "Failed to remove member.";

    const status =
      message.includes(
        "Only active verified HODs"
      ) ||
      message.includes(
        "not in your hospital"
      ) ||
      message.includes("Only Team Admins") ||
      message.includes("not in your team")
        ? 403
        : message.includes(
            "Member not found"
          )
          ? 404
          : 400;

    return res.status(status).json({
      error: message
    });
  }
});

// ── POST /leave ─────────────────────────────────────────────────────────────
router.post("/leave", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
   

    await db.runTransaction(async (tx) => {
     const memRef = db.collection("team_members").doc(uid);
const memSnap = await tx.get(memRef);
     

      if (!memSnap.exists) throw new Error("No active membership to leave.");
      const me = memSnap.data()!;
      if (!isActiveStatus(me.status)) {
        throw new Error("No active membership to leave.");
      }
      if (isTeamAdmin(me)) {
        // TEAM-A08: count only other active, approved members (by hospitalId and teamId).
        // The only person left in a team may still leave it.
        const { otherAdmins, otherActive } = await countOtherVerifiedInTx(tx, memberTeamId(me), uid);
        if (otherActive > 0 && otherAdmins === 0) {
          throw new Error("Cannot leave team: You are the sole active Team Admin. Please appoint another Team Admin first.");
        }
      }

      const userRef = db.collection("users").doc(uid);
      // PAY-TEAM-10: keep the doctor's own paid seat (read before any write).
      const leavingUserSnap = await tx.get(userRef);
      const leavingSeatPatch = keepOwnSeatPatch(me, leavingUserSnap.exists ? leavingUserSnap.data() : null);
tx.update(memRef, {
  status: "inactive",
  leftAt: nowIso(),
  updatedAt: nowIso(),
  reason: "voluntary"
});
     // Clear only the team mirror. NEVER touch subscriptionTier (the doctor's own paid plan),
     // and keep users.hospital (their workplace name) so the mandatory profile stays complete.
     tx.set(
  userRef,
  {
    hospitalId: "",
    teamId: "",
    isTeamAdmin: false,
    teamRole: "",
    isRotaManager: false,
    rotaManager: false,
    ...(leavingSeatPatch || {}),
    updatedAt: nowIso()
  },
  { merge: true }
);
/*
 * Security audit:
 * Record voluntary departure from the department
 * in the SAME transaction.
 */
const leaveAuditRef =
  db.collection("teamAuditLog").doc();

tx.set(
  leaveAuditRef,
  {
    id: leaveAuditRef.id,

    eventType:
      "TEAM_MEMBER_LEFT",

    actorUid:
      uid,

    actorEmail:
      (req.user?.email || me.email || "")
        .trim()
        .toLowerCase(),

    actorType:
      "member",

    hospitalId:
      me.hospitalId || "",

    hospitalName:
      me.hospitalName ||
      me.hospital ||
      "",

    targetUid:
      uid,

    targetEmail:
      String(me.email || req.user?.email || "")
        .trim()
        .toLowerCase(),

    targetRole:
      me.role || "",

    previousStatus:
      "active",

    newStatus:
      "inactive",

    membershipVerifiedAtLeave:
      me.membershipVerified === true,

    reason:
      "voluntary",

    createdAt:
      nowIso()
  }
);
});

    return res.json({ success: true });
  } catch (error: any) {
    console.error("Error leaving team:", error);
    return res.status(400).json({ error: error.message || "Failed to leave team." });
  }
});

// ── POST /approve-hod-claim ────────────────────────────────────────────────
router.post("/approve-hod-claim", async (req: AuthRequest, res) => {
  try {
    if (!isPlatformAdminReq(req)) {
      return res.status(403).json({
        error: "Forbidden. Only the platform administrator (varahgrp@gmail.com) can approve HOD claims."
      });
    }

    const { claimId, hospitalId: explicitHospitalId, hospitalName: explicitHospitalName } = req.body || {};
    if (!claimId) {
      return res.status(400).json({ error: "claimId is required." });
    }

    const claimRef = db.collection("hodClaimRequests").doc(String(claimId));
    const claimSnap = await claimRef.get();
    if (!claimSnap.exists) {
      return res.status(404).json({ error: "HOD claim request not found." });
    }

    const claim = claimSnap.data()!;
    if (claim.status !== "pending") {
      return res.status(400).json({ error: "Claim is not pending approval." });
    }

    const claimantUid = String(claim.claimedByUid || "").trim();
    if (!claimantUid) {
      return res.status(400).json({ error: "Claim does not have a valid claimant UID." });
    }

    // Verify claimant identity in Firebase Auth
    let claimantRecord;
    try {
      claimantRecord = await adminAuth.getUser(claimantUid);
    } catch {
      return res.status(400).json({ error: "Claimant Firebase user record not found." });
    }

    // Teams audit C3 (20 Nov 2026): an HOD is made HOD of the team they are actually in.
    // The old path built a hospital id from the claim's hospital NAME, which never matches an
    // in-app team id ("team_…"), so approved HODs landed in an empty team with broken access.
    // Teams are created and run by their own lead; the platform only confirms the title.
    const claimantMemberSnap = await db.collection("team_members").doc(claimantUid).get();
    const claimantMember = claimantMemberSnap.exists ? claimantMemberSnap.data()! : null;
    const claimantTeamId = claimantMember && isActiveStatus(claimantMember.status)
      ? memberTeamId(claimantMember) // TEAM-A19
      : "";
    if (!claimantTeamId) {
      return res.status(400).json({
        code: "HOD_CLAIMANT_NOT_IN_TEAM",
        error: "This doctor is not in a team yet. Ask them to create their hospital's team (they become its lead) or join it. Then approve again, or their team admin can make them HOD."
      });
    }
    void resolveHodHospital; void explicitHospitalId; void explicitHospitalName; // name-based ids are no longer used
    const resolvedHospitalId = claimantTeamId;
    const rawHospitalName = String(claimantMember!.hospitalName || claimantMember!.hospital || claim.hospitalName || "").trim();

    // Duplicate HOD / moving a doctor out of another team needs an explicit second confirmation.
    const warnings = await hodApprovalWarnings(db, claimantUid, resolvedHospitalId, rawHospitalName);
    if (warnings.length > 0 && req.body?.confirmWarnings !== true) {
      return res.status(409).json({
        code: "HOD_APPROVAL_NEEDS_CONFIRMATION",
        error: `Check before approving: ${warnings.join(" ")}`,
        warnings,
      });
    }

    const now = nowIso();
    const adminUid = req.user!.uid;
    const adminEmail = req.user!.email || PLATFORM_ADMIN_EMAIL;

    const batch = db.batch();

    // 1. Establish canonical team_members/{claimedByUid}
    const memberRef = db.collection("team_members").doc(claimantUid);
    batch.set(
      memberRef,
      {
        id: claimantUid,
        uid: claimantUid,
        name: claim.claimedByName || claimantRecord.displayName || "Dr. HOD",
        email: (claim.claimedByEmail || claimantRecord.email || "").trim().toLowerCase(),
        role: "HOD / Department Lead",
        status: "active",
        membershipVerified: true,
        teamId: resolvedHospitalId,
        hospitalId: resolvedHospitalId,
        hospital: rawHospitalName,
        hospitalName: rawHospitalName,
        isTeamAdmin: true,
        teamRole: "admin",
        assignedBy: adminEmail,
        approvedBy: adminUid,
        approvedAt: now,
        updatedAt: now,
        requestProvenance: "platform_admin_approved_hod_claim",
        // P1-5 (15 Dec 2026): "" = shift not set yet. "Active" is not a shift id and showed "Shift not set · On Duty".
        shift: ""
      },
      { merge: true }
    );

    // 2. Update users/{claimedByUid} profile mirror
    const userRef = db.collection("users").doc(claimantUid);
    batch.set(
      userRef,
      {
        role: "HOD / Department Lead",
        hospitalId: resolvedHospitalId,
        teamId: resolvedHospitalId,
        isTeamAdmin: true,
        teamRole: "admin",
        updatedAt: now
      },
      { merge: true }
    );

    // 3. Update hodClaimRequests/{claimId} -> approved
    batch.update(claimRef, {
      status: "approved",
      reviewedAt: now,
      reviewedBy: adminUid,
      reviewedByEmail: adminEmail,
      resolvedHospitalId,
      resolvedHospitalName: rawHospitalName
    });

    // 4. Add teamAuditLog entry
    const auditRef = db.collection("teamAuditLog").doc();
    batch.set(auditRef, {
      action: "approve_hod_claim",
      actorUid: adminUid,
      actorEmail: adminEmail,
      actorRole: "platform_admin",
      targetUid: claimantUid,
      targetEmail: (claim.claimedByEmail || claimantRecord.email || "").trim().toLowerCase(),
      claimId,
      hospitalId: resolvedHospitalId,
      hospitalName: rawHospitalName,
      assignedRole: "HOD / Department Lead",
      warningsAcknowledged: warnings,
      timestamp: now
    });

    await batch.commit();

    return res.json({
      success: true,
      message: `Approved ${claim.claimedByName} as HOD of ${rawHospitalName}.`,
      hospitalId: resolvedHospitalId,
      hospitalName: rawHospitalName
    });
  } catch (err: any) {
    console.error("Error approving HOD claim:", err);
    return res.status(500).json({
      error: err.message || "Failed to approve HOD claim."
    });
  }
});

// ── GET /my-team ────────────────────────────────────────────────────────────
router.get("/my-team", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const memberSnap = await getDocWithRestFallback("team_members", uid, req.headers.authorization);

    if (!memberSnap.exists) {
      return res.json({ hasTeam: false });
    }

    const member = memberSnap.data!;
    const status = String(member.status || "").trim().toLowerCase();

    if (status === "pending_approval") {
      return res.json({
        hasTeam: false,
        pendingRequest: {
          teamId: member.teamId || member.hospitalId,
          hospitalName: member.hospitalName || member.hospital,
          teamName: member.teamName || member.hospitalName || member.hospital,
          department: member.department || "Emergency Medicine",
          status: "pending_approval",
          requestedAt: member.requestedAt || member.createdAt
        }
      });
    }

    // Roster access requires an active, verified membership.
if (!isActiveStatus(status)) {
  return res.json({ hasTeam: false });
}

if (member.membershipVerified !== true) {
  return res.status(403).json({
    error: "Team membership has not been verified."
  });
}

// Never resolve a roster using the hospital display name.
const teamId = String(
  member.hospitalId || member.teamId || ""
).trim();

if (!teamId) {
  return res.status(409).json({
    error: "Canonical team identity is missing."
  });
}

if (
  member.teamId &&
  member.hospitalId &&
  String(member.teamId).trim() !==
    String(member.hospitalId).trim()
) {
  return res.status(409).json({
    error: "Team identity mismatch. Contact ErMate support."
  });
}

    // Load team document
    let teamData: any = null;
    const teamSnap = await getDocWithRestFallback("teams", teamId, req.headers.authorization);
    if (teamSnap.exists) {
      teamData = teamSnap.data!;
    } else {
      teamData = {
        id: teamId,
        teamName: member.teamName || member.hospitalName || member.hospital || "Emergency Team",
        hospitalName: member.hospitalName || member.hospital || "Hospital",
        department: member.department || "Emergency Medicine",
        erPhysicalBedCapacity: 30,
        // TEAM-11: an active membership never means the institution is verified.
        verificationStatus: "unverified",
        isInstitutionallyVerified: false
      };
    }

    const callerIsAdmin = hasTeamAdminAuthority(member) || isPlatformAdminReq(req);

    // Fetch team members
    // TEAM-12 (2 Dec 2026): only the canonical team id. The old fallback to the hospital NAME on a
    // query error could show another same-name hospital's roster; an error now stays an error.
    const membersSnap = await db.collection("team_members")
      .where("hospitalId", "==", teamId)
      .get();

    const members: any[] = [];
    const pendingRequests: any[] = [];

    membersSnap.docs.forEach((docSnap) => {
      const data = docSnap.data();
      const mStatus = String(data.status || "").trim().toLowerCase();
      const verifiedActive =
  isActiveStatus(mStatus) &&
  data.membershipVerified === true;

const admin = verifiedActive && isTeamAdmin(data);

const item = {
  id: docSnap.id,
  uid: docSnap.id,

  name:
    data.name ||
    (data.email ? data.email.split("@")[0] : "Clinician"),

  email: data.email || "",
  role: data.role || "",
  status: data.status || "",

  hospitalId: teamId,
  teamId: teamId,

  hospital:
    teamData.hospitalName ||
    data.hospital ||
    "",

  hospitalName:
    teamData.hospitalName ||
    data.hospitalName ||
    "",

  teamName:
    teamData.teamName ||
    data.teamName ||
    "",

  department:
    data.department ||
    teamData.department ||
    "",

  membershipVerified:
    data.membershipVerified === true,

  isTeamAdmin: admin,
  isAdmin: admin,

  teamRole: admin ? "admin" : "member",

  isRotaManager:
    verifiedActive &&
    (
      admin ||
      data.isRotaManager === true ||
      data.rotaManager === true
    ),

  verificationStatus:
    teamData.verificationStatus || "unverified",

  isInstitutionallyVerified:
    teamData.isInstitutionallyVerified === true,

  shift: data.shift || "",
  joinedAt: data.joinedAt || data.createdAt || null,
  requestedAt: data.requestedAt || null,
  updatedAt: data.updatedAt || null
};

if (verifiedActive) {
  members.push(item);
} else if (
  mStatus === "pending_approval" &&
  callerIsAdmin
) {
  pendingRequests.push(item);
}
    });

    return res.json({
      hasTeam: true,
      team: {
        id: teamId,
        teamName: teamData.teamName || member.teamName || member.hospitalName || teamId,
        hospitalName: teamData.hospitalName || member.hospitalName || member.hospital || teamId,
        department: teamData.department || member.department || "Emergency Medicine",
        erPhysicalBedCapacity: teamData.erPhysicalBedCapacity || 30,
        // TEAM-11: the institution badge comes only from the team record, never from membershipVerified.
        verificationStatus: teamData.verificationStatus || "unverified",
        isInstitutionallyVerified: teamData.isInstitutionallyVerified === true,
        activeInviteToken: callerIsAdmin ? (teamData.activeInviteToken || null) : null,
        activeInviteExpiresAt: callerIsAdmin ? (teamData.activeInviteExpiresAt || null) : null
      },
      members,
      pendingRequests: callerIsAdmin ? pendingRequests : [],
      isTeamAdmin: callerIsAdmin,
      myRole: member.role || "",
      verificationStatus: teamData.verificationStatus || "unverified"
    });
  } catch (error: any) {
    console.error("Error loading my team:", error);
    return res.status(500).json({ error: error.message || "Failed to load team data." });
  }
});

// ── POST /update-team ───────────────────────────────────────────────────────
router.post("/update-team", async (req: AuthRequest, res) => {
  // P0-6 (15 Dec 2026): Team Settings now saves here.
  // TEAM-A09 / A10 (15 Dec 2026, Batch 3): the team record, the shift settings (the AUTHORITATIVE bed
  // capacity), the live invite's names and the audit entry are written in ONE transaction, with the
  // Team Admin check and the occupied-bed check inside it. The copies on each member's own records are
  // refreshed afterwards; if that part fails the settings are still saved and the reply says so.
  // The hospital name is NOT changed here (tied to the hospital directory and the one-team-per-hospital
  // check); only the platform admin may correct it.
  try {
    const uid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);
    const { teamId: rawTeamId, teamName, hospitalName, department, erPhysicalBedCapacity } = req.body || {};
    const teamId = String(rawTeamId || "").trim();
    const actorEmail = (req.user?.email || "").trim().toLowerCase();

    if (!teamId) {
      return res.status(400).json({ error: "teamId is required." });
    }

    const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
    const wantName = teamName !== undefined ? clean(teamName) : undefined;
    const wantDept = department !== undefined ? clean(department) : undefined;
    const wantHospital = hospitalName !== undefined ? clean(hospitalName) : undefined;
    const wantCap = erPhysicalBedCapacity !== undefined && erPhysicalBedCapacity !== null && String(erPhysicalBedCapacity).trim() !== ""
      ? Number(erPhysicalBedCapacity) : undefined;
    if (wantName !== undefined && (wantName.length < 2 || wantName.length > 100)) return res.status(400).json({ error: "Team name must be 2–100 characters." });
    if (wantDept !== undefined && (wantDept.length < 2 || wantDept.length > 100)) return res.status(400).json({ error: "Department must be 2–100 characters." });
    if (wantCap !== undefined && (!Number.isInteger(wantCap) || wantCap < 1 || wantCap > 1000)) {
      return res.status(400).json({ error: "ER bed capacity must be a whole number from 1 to 1000." });
    }

    const teamRef = db.collection("teams").doc(teamId);
    const shiftRef = db.collection("hospital_shifts").doc(teamId);

    const result = await db.runTransaction(async (tx) => {
      await assertTeamAdminOfInTx(tx, uid, teamId, isAdmin, "change team settings");
      const teamSnap = await tx.get(teamRef);
      if (!teamSnap.exists) throw Object.assign(new Error("Team not found."), { http: 404 });
      const team = teamSnap.data() || {};
      const shiftSnap = await tx.get(shiftRef);
      const shiftDoc = shiftSnap.exists ? shiftSnap.data() || {} : {};

      const updates: any = {};
      if (wantName !== undefined && wantName !== team.teamName) updates.teamName = wantName;
      if (wantDept !== undefined && wantDept !== team.department) updates.department = wantDept;
      if (wantHospital !== undefined && wantHospital !== clean(team.hospitalName)) {
        if (!isAdmin) throw Object.assign(new Error("The hospital name can't be changed from Team Settings. Contact ErMate support to correct it."), { http: 403 });
        if (wantHospital.length < 2 || wantHospital.length > 100) throw Object.assign(new Error("Hospital name must be 2–100 characters."), { http: 400 });
        updates.hospitalName = wantHospital;
      }
      const previousCapacity = Number.isInteger(Number(shiftDoc.erPhysicalBedCapacity)) ? Number(shiftDoc.erPhysicalBedCapacity) : (Number(team.erPhysicalBedCapacity) || null);
      if (wantCap !== undefined && wantCap !== previousCapacity) {
        const problem = checkBedCapacity(wantCap, await readActiveTeamCasesInTx(tx, teamId, await teamLegacyHospitalNamesInTx(tx, teamId, [team.hospitalName, ...(Array.isArray(team.legacyHospitalNames) ? team.legacyHospitalNames : [])])));
        if (problem) throw Object.assign(new Error(problem), { http: 409, code: "BEDS_IN_USE" });
        updates.erPhysicalBedCapacity = wantCap;
      }
      // Read the live invite before any write (transaction rule: all reads first).
      const activeHash = String(team.activeInviteTokenHash || "");
      const invRef = activeHash ? db.collection("teamInvites").doc(activeHash) : null;
      const invSnap = invRef && (updates.teamName || updates.department || updates.hospitalName) ? await tx.get(invRef) : null;

      if (Object.keys(updates).length === 0) return { updates, previousCapacity, unchanged: true };

      const now = nowIso();
      // TEAM-A22 (16 Dec 2026): every saved change gets a new revision; member copies are written only
      // while the team is still at the revision they were built from (see the mirror below).
      const settingsRevision = (Number(team.settingsRevision) || 0) + 1;
      tx.set(teamRef, { ...updates, settingsRevision, updatedAt: now }, { merge: true });
      const shiftUpdates: any = {
        id: teamId, hospitalId: teamId,
        hospital: String(updates.hospitalName || team.hospitalName || shiftDoc.hospital || teamId),
        updatedAt: now, updatedByUid: uid, updatedByEmail: actorEmail,
      };
      if (updates.erPhysicalBedCapacity) shiftUpdates.erPhysicalBedCapacity = updates.erPhysicalBedCapacity;
      if (updates.teamName) shiftUpdates.teamName = updates.teamName;
      tx.set(shiftRef, shiftUpdates, { merge: true });
      if (invSnap?.exists) {
        const invPatch: any = {};
        if (updates.teamName) invPatch.teamName = updates.teamName;
        if (updates.department) invPatch.department = updates.department;
        if (updates.hospitalName) invPatch.hospitalName = updates.hospitalName;
        tx.set(invRef!, invPatch, { merge: true });
      }
      const auditRef = db.collection("teamAuditLog").doc();
      tx.set(auditRef, {
        id: auditRef.id, eventType: "TEAM_UPDATED", actorUid: uid, actorEmail, teamId, updates,
        ...(updates.erPhysicalBedCapacity ? { previousCapacity } : {}),
        createdAt: now,
      });
      return { updates, previousCapacity, unchanged: false };
    });

    // TEAM-A22 (15 Dec 2026; corrected 16 Dec 2026): each member is updated in its OWN transaction that reads
    // the authoritative settings — teams/{id} (name, department, hospital, settingsRevision) and
    // hospital_shifts/{id} (bed capacity) — together with the member record, and builds the copy from that
    // read. A newer save landing mid-sync makes the transaction retry with the newer values, so a copy can
    // never be older than the settings at the moment it is written, and name + capacity always come from the
    // same moment. Each copy records the revision it was built from. A member who moved is skipped.
    // Saving again ("Nothing changed") repairs copies that failed last time.
    const updates = result.updates;
    let membersUpdated = 0;
    let mirrorsComplete = true;
    const superseded = false; // kept in the reply for older app versions; copies are always the newest now
    try {
      const [byHospital, byTeam] = await Promise.all([
        db.collection("team_members").where("hospitalId", "==", teamId).get(),
        db.collection("team_members").where("teamId", "==", teamId).get()
      ]);
      const seen = new Set<string>();
      const ids = [...byHospital.docs, ...byTeam.docs].map((d: any) => d.id).filter((id: string) => (seen.has(id) ? false : (seen.add(id), true)));
      for (const memberUid of ids) {
        const outcome = await db.runTransaction(async (tx) => {
          const ts = await tx.get(teamRef);
          const ss = await tx.get(shiftRef);
          const ms = await tx.get(db.collection("team_members").doc(memberUid));
          const m = ms.exists ? ms.data() || {} : null;
          // Only records that still belong to THIS team (a member may have moved since the query).
          if (!m || memberTeamId(m) !== teamId || !ts.exists) return "skipped";
          const t = ts.data() || {};
          const sh = ss.exists ? ss.data() || {} : {};
          const rev = Number(t.settingsRevision) || 0;
          const memberPatch: any = {};
          if (t.teamName) memberPatch.teamName = String(t.teamName);
          if (t.department) memberPatch.department = String(t.department);
          if (t.hospitalName) { memberPatch.hospitalName = String(t.hospitalName); memberPatch.hospital = String(t.hospitalName); }
          const userPatch: any = { ...memberPatch };
          const capNow = Number(sh.erPhysicalBedCapacity);
          if (Number.isInteger(capNow) && capNow > 0) userPatch.erPhysicalBedCapacity = capNow;
          if (Object.keys(userPatch).length === 0) return "skipped";
          const now = nowIso();
          tx.set(ms.ref, { ...memberPatch, teamSettingsRevision: rev, updatedAt: now }, { merge: true });
          if (isActiveStatus(m.status)) {
            tx.set(db.collection("users").doc(memberUid), { ...userPatch, teamSettingsRevision: rev, updatedAt: now }, { merge: true });
            return "updated";
          }
          return "member_only";
        });
        if (outcome === "updated") membersUpdated++;
      }
    } catch (mirrorErr: any) {
      mirrorsComplete = false;
      console.error("Team settings saved; member copies not fully refreshed:", mirrorErr?.message || mirrorErr);
    }

    if (result.unchanged) {
      return res.json({ success: true, message: mirrorsComplete ? "Nothing changed." : "Nothing changed. Some members may still see old details — try again.", team: {}, membersUpdated, mirrorsComplete, superseded });
    }

    return res.json({
      success: true,
      message: mirrorsComplete ? "Team settings saved." : "Team settings saved. Some members may see the old details until their app refreshes.",
      team: updates, membersUpdated, mirrorsComplete, superseded
    });
  } catch (error: any) {
    if (error?.http) return res.status(error.http).json({ error: error.message, code: error.code });
    console.error("Error updating team:", error);
    return res.status(400).json({ error: error.message || "Failed to update team settings." });
  }
});

// ── POST /bed-capacity ──────────────────────────────────────────────────────
// TEAM-A10 (15 Dec 2026): the ONE way the app changes a team's ER bed capacity (Facility settings,
// Hospital & ER setup). Team Admin / HOD / Rota Manager of the team. Never below an occupied bed.
// hospital_shifts (authoritative) + teams copy + audit in one transaction.
router.post("/bed-capacity", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);
    const capacity = Number(req.body?.capacity);
    const actorEmail = (req.user?.email || "").trim().toLowerCase();
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 1000) {
      return res.status(400).json({ error: "ER bed capacity must be a whole number from 1 to 1000." });
    }
    const callerRef = db.collection("team_members").doc(uid);

    const out = await db.runTransaction(async (tx) => {
      const callerSnap = await tx.get(callerRef);
      const me = callerSnap.exists ? callerSnap.data() || {} : null;
      let teamId = me && isActiveStatus(me.status) && me.membershipVerified === true ? memberTeamId(me) : "";
      if (isAdmin && req.body?.teamId) teamId = String(req.body.teamId).trim();
      if (!teamId) throw Object.assign(new Error("Join a team to set the ER bed capacity for it."), { http: 403 });
      if (!isAdmin && !canOverrideDuty(me)) {
        throw Object.assign(new Error("Only the Team Admin, HOD or a Rota Manager can change ER bed capacity."), { http: 403 });
      }
      const shiftRef = db.collection("hospital_shifts").doc(teamId);
      const teamRef = db.collection("teams").doc(teamId);
      const shiftSnap = await tx.get(shiftRef);
      const teamSnap = await tx.get(teamRef);
      const shiftDoc = shiftSnap.exists ? shiftSnap.data() || {} : {};
      const team = teamSnap.exists ? teamSnap.data() || {} : {};
      const previous = Number.isInteger(Number(shiftDoc.erPhysicalBedCapacity)) ? Number(shiftDoc.erPhysicalBedCapacity) : null;
      if (previous === capacity) return { teamId, capacity, previous, unchanged: true };
      const problem = checkBedCapacity(capacity, await readActiveTeamCasesInTx(tx, teamId, await teamLegacyHospitalNamesInTx(tx, teamId, [team.hospitalName, shiftDoc.hospital, ...(Array.isArray(team.legacyHospitalNames) ? team.legacyHospitalNames : [])])));
      if (problem) throw Object.assign(new Error(problem), { http: 409, code: "BEDS_IN_USE" });

      const now = nowIso();
      tx.set(shiftRef, {
        id: teamId, hospitalId: teamId,
        hospital: String(shiftDoc.hospital || team.hospitalName || me?.hospitalName || teamId),
        erPhysicalBedCapacity: capacity,
        updatedAt: now, updatedByUid: uid, updatedByEmail: actorEmail,
      }, { merge: true });
      // TEAM-A22: a capacity change is a settings change too — older member-copy syncs stop.
      if (teamSnap.exists) tx.set(teamRef, { erPhysicalBedCapacity: capacity, settingsRevision: (Number(team.settingsRevision) || 0) + 1, updatedAt: now }, { merge: true });
      const auditRef = db.collection("teamAuditLog").doc();
      tx.set(auditRef, { id: auditRef.id, eventType: "BED_CAPACITY_CHANGED", actorUid: uid, actorEmail, teamId, from: previous, to: capacity, createdAt: now });
      return { teamId, capacity, previous, unchanged: false };
    });

    return res.json({ success: true, ...out });
  } catch (error: any) {
    if (error?.http) return res.status(error.http).json({ error: error.message, code: error.code });
    console.error("Error setting bed capacity:", error);
    return res.status(500).json({ error: "Could not save the bed capacity. Please try again." });
  }
});

// ── POST /set-team-admin ────────────────────────────────────────────────────
router.post("/set-team-admin", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);
    const { memberId, isTeamAdmin: targetIsAdmin } = req.body || {};

    if (!memberId) {
      return res.status(400).json({ error: "memberId is required." });
    }

    const willBeAdmin = Boolean(targetIsAdmin);
    const targetRef = db.collection("team_members").doc(String(memberId));
    const callerRef = db.collection("team_members").doc(uid);
    const userRef = db.collection("users").doc(String(memberId));
    const auditRef = db.collection("teamAuditLog").doc();

    // TEAM-06 / TEAM-07 (2 Dec 2026): checks and writes in ONE transaction, all admin flags
    // cleared on revoke, HOD keeps admin, and success is returned only when it is really true.
    await db.runTransaction(async (tx) => {
      const targetSnap = await tx.get(targetRef);
      if (!targetSnap.exists) throw new Error("Member not found.");
      const target = targetSnap.data()!;
      const teamId = memberTeamId(target);

      if (!isAdmin) {
        const callerSnap = await tx.get(callerRef);
        const caller = callerSnap.exists ? callerSnap.data()! : null;
        if (!caller || !hasTeamAdminAuthority(caller)) {
          throw new Error("Only Team Admins can appoint admins.");
        }
        if (!teamId || memberTeamId(caller) !== teamId) {
          throw new Error("Target member is not in your team.");
        }
      }

      if (willBeAdmin && !isActiveStatus(target.status)) {
        throw new Error("Only active members can be made Team Admin.");
      }

      if (!willBeAdmin) {
        if (target.membershipVerified === true && isExactHospitalAdminRole(target.role)) {
          throw new Error(HOD_KEEPS_ADMIN_MSG);
        }
        if (isTeamAdmin(target)) {
          await assertAnotherAdminInTx(tx, teamId, targetRef.id);
        }
      }

      const updates: any = { ...(willBeAdmin ? ADMIN_FLAGS_ON : ADMIN_FLAGS_OFF), updatedAt: nowIso() };
      const adminAfter = isTeamAdmin({ ...target, ...updates });
      if (willBeAdmin !== adminAfter) {
        throw new Error("Team Admin status could not be changed for this member.");
      }

      tx.update(targetRef, updates);
      tx.set(userRef, {
        isTeamAdmin: updates.isTeamAdmin,
        teamRole: updates.teamRole,
        updatedAt: updates.updatedAt
      }, { merge: true });
      tx.set(auditRef, {
        id: auditRef.id,
        eventType: willBeAdmin ? "TEAM_ADMIN_APPOINTED" : "TEAM_ADMIN_REVOKED",
        actorUid: uid,
        actorEmail: (req.user?.email || "").trim().toLowerCase(),
        targetUid: String(memberId),
        targetEmail: target.email || "",
        teamId,
        createdAt: updates.updatedAt
      });
    });

    return res.json({
      success: true,
      message: willBeAdmin ? "Member appointed as Team Admin." : "Team Admin status revoked.",
      isTeamAdmin: willBeAdmin
    });
  } catch (error: any) {
    console.error("Error setting team admin:", error);
    const message = error?.message || "Failed to update admin role.";
    const status = /Only Team Admins|not in your team/.test(message) ? 403
      : /not found/i.test(message) ? 404 : 400;
    return res.status(status).json({ error: message });
  }
});

// (Removed "/appoint-admin": it re-sent the request to itself in a loop and nothing called it.
//  Use POST /set-team-admin with { memberId, isTeamAdmin: true }.)

// ── POST /set-rota-manager (Appoint or Revoke Rota Manager — Team Admin / HOD / Platform Admin) ──
router.post("/set-rota-manager", async (req: AuthRequest, res) => {
  // P0-8 (15 Dec 2026): checks and writes in ONE transaction; only an active, verified member of the
  // caller's own team can be made Rota Manager.
  try {
    const uid = req.user!.uid;
    const isAdmin = isPlatformAdminReq(req);
    const { memberId, isRotaManager } = req.body || {};

    if (!memberId) {
      return res.status(400).json({ error: "memberId is required." });
    }

    const willBeRotaManager = isRotaManager === true;
    const targetRef = db.collection("team_members").doc(String(memberId));
    const callerRef = db.collection("team_members").doc(uid);
    const userRef = db.collection("users").doc(String(memberId));
    const auditRef = db.collection("teamAuditLog").doc();

    await db.runTransaction(async (tx) => {
      const targetSnap = await tx.get(targetRef);
      if (!targetSnap.exists) throw new Error("Team member not found.");
      const target = targetSnap.data()!;
      const teamId = memberTeamId(target);

      if (!isAdmin) {
        const callerSnap = await tx.get(callerRef);
        const caller = callerSnap.exists ? callerSnap.data()! : null;
        if (!caller || !hasTeamAdminAuthority(caller) || caller.membershipVerified !== true) {
          throw new Error("Only Team Admins can assign Rota Manager permissions.");
        }
        if (!teamId || memberTeamId(caller) !== teamId) {
          throw new Error("Target member is not in your team.");
        }
      }

      if (willBeRotaManager && (!isActiveStatus(target.status) || target.membershipVerified !== true)) {
        throw new Error("Only active, approved members can be made Rota Manager.");
      }

      const now = nowIso();
      tx.update(targetRef, { isRotaManager: willBeRotaManager, rotaManager: willBeRotaManager, updatedAt: now });
      tx.set(userRef, { isRotaManager: willBeRotaManager, rotaManager: willBeRotaManager, updatedAt: now }, { merge: true });
      tx.set(auditRef, {
        id: auditRef.id,
        eventType: willBeRotaManager ? "ROTA_MANAGER_APPOINTED" : "ROTA_MANAGER_REVOKED",
        actorUid: uid,
        actorEmail: (req.user?.email || "").trim().toLowerCase(),
        targetUid: String(memberId),
        targetEmail: target.email || "",
        teamId,
        createdAt: now
      });
    });

    return res.json({
      success: true,
      message: willBeRotaManager ? "Member appointed as Rota Manager." : "Rota Manager permission removed.",
      isRotaManager: willBeRotaManager
    });
  } catch (error: any) {
    console.error("Error setting rota manager:", error);
    const message = error?.message || "Failed to update rota manager role.";
    const status = /Only Team Admins|not in your team/.test(message) ? 403 : /not found/i.test(message) ? 404 : 400;
    return res.status(status).json({ error: message });
  }
});

// ── POST /verify-team (Institutional Verification — Platform Admin only) ─────
router.post("/verify-team", async (req: AuthRequest, res) => {
  try {
    if (!isPlatformAdminReq(req)) {
      return res.status(403).json({ error: "Only the platform administrator (varahgrp@gmail.com) can perform institutional verification." });
    }

    const { teamId, verify } = req.body || {};
    if (!teamId) {
      return res.status(400).json({ error: "teamId is required." });
    }

    const isVerified = verify !== false;
    const now = nowIso();

    const teamRef = db.collection("teams").doc(String(teamId));
    await teamRef.set({
      verificationStatus: isVerified ? "verified" : "unverified",
      isInstitutionallyVerified: isVerified,
      verifiedAt: isVerified ? now : null,
      verifiedBy: isVerified ? req.user!.uid : null,
      updatedAt: now
    }, { merge: true });

    // Update active members in the team.
    // The badge only changes how the team is labelled. It must never switch a member's access off:
    // membershipVerified is what lets a member see the team's cases, so removing the badge leaves it alone.
    const membersSnap = await db.collection("team_members").where("hospitalId", "==", String(teamId)).get();
    const batch = db.batch();
    membersSnap.docs.forEach((docSnap) => {
      const data = docSnap.data();
      if (ACTIVE_STATUS_SPELLINGS.includes(String(data.status || "").trim()) || ["active", "active (joined)"].includes(String(data.status || "").trim().toLowerCase())) {
        batch.update(docSnap.ref, {
          verificationStatus: isVerified ? "verified" : "unverified",
          ...(isVerified ? { membershipVerified: true } : {}),
          updatedAt: now
        });
      }
    });
    await batch.commit();

    const auditRef = db.collection("teamAuditLog").doc();
    await auditRef.set({
      id: auditRef.id,
      eventType: isVerified ? "TEAM_INSTITUTIONALLY_VERIFIED" : "TEAM_VERIFICATION_REVOKED",
      actorUid: req.user!.uid,
      actorEmail: PLATFORM_ADMIN_EMAIL,
      teamId: String(teamId),
      createdAt: now
    }).catch(() => {});

    return res.json({
      success: true,
      message: isVerified ? "Team has been institutionally verified." : "Team institutional verification revoked.",
      verificationStatus: isVerified ? "verified" : "unverified"
    });
  } catch (error: any) {
    console.error("Error verifying team:", error);
    return res.status(400).json({ error: error.message || "Failed to verify team." });
  }
});

// ── POST /create-team (WhatsApp-Style Team Creation) ────────────────────────
const LEGACY_RECORDS_REVIEW_MESSAGE = (name: string) =>
  `Another hospital named "${name}" already uses ErMate Teams, and older records saved under this hospital name still need to be moved to the right team. To keep patient records private, please contact ErMate support to create your team.`;

const handleCreateTeam = async (req: AuthRequest, res: any) => {
  try {
    const uid = req.user!.uid;
    const userEmail = (req.user!.email || "").trim().toLowerCase();
    const { teamName, hospitalName, workplaceName, department, erPhysicalBedCapacity, professionalRole } = req.body || {};

    const rawHospitalName = String(hospitalName || workplaceName || "").trim();
    if (!rawHospitalName || rawHospitalName.length < 2) {
      return res.status(400).json({ error: "A valid hospital or workplace name (at least 2 characters) is required." });
    }

    const cleanTeamName = String(teamName || "").trim() || `${rawHospitalName} ER Team`;
    const cleanDepartment = String(department || "").trim() || "Emergency Medicine";

    let parsedBedCapacity = 30;
    if (erPhysicalBedCapacity !== undefined && erPhysicalBedCapacity !== null && String(erPhysicalBedCapacity).trim() !== "") {
      const cap = Number(erPhysicalBedCapacity);
      if (!Number.isInteger(cap) || cap < 1 || cap > 1000) {
        return res.status(400).json({ error: "ER Physical Bed Capacity must be a strict integer between 1 and 1000." });
      }
      parsedBedCapacity = cap;
    }

    // Secure unique team identifier generated on trusted backend
    const prefix = rawHospitalName.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16) || "team";
    const uniqueTeamId = `team_${prefix}_${Date.now()}_${randomBytes(4).toString("hex")}`;

    const memberRef = db.collection("team_members").doc(uid);
    const userRef = db.collection("users").doc(uid);
    const teamRef = db.collection("teams").doc(uniqueTeamId);
    const shiftRef = db.collection("hospital_shifts").doc(uniqueTeamId);

    const existingUserSnap = await userRef.get().catch(() => null);
    const creatorUser = existingUserSnap && existingUserSnap.exists ? existingUserSnap.data()! : {};

    // Resolve creator's professional designation (NEVER automatically forced to HOD or Resident).
    // TEAM-01 (2 Dec 2026): users.role is a legacy field that signup always saves as "EM Resident";
    // the designation the doctor actually chose lives in users.displayRole. Order: what the app
    // sent, then displayRole, then the legacy role.
    let creatorClinicalRole = "Emergency Physician";
    const sentRole = typeof professionalRole === "string" ? professionalRole.trim().slice(0, 100) : "";
    const profileRole = typeof creatorUser.displayRole === "string" ? creatorUser.displayRole.trim().slice(0, 100) : "";
    const legacyRole = typeof creatorUser.role === "string" ? creatorUser.role.trim().slice(0, 100) : "";
    if (sentRole && !(sentRole.toLowerCase() === "em resident" && profileRole && profileRole.toLowerCase() !== "em resident")) {
      creatorClinicalRole = sentRole;
    } else if (profileRole) {
      creatorClinicalRole = profileRole;
    } else if (legacyRole) {
      creatorClinicalRole = legacyRole;
    }

    // One team per hospital (Neeraj, 20 Nov 2026): if this hospital already has a live team,
    // the doctor requests to join it instead of creating a second one.
    const myHospital = identityFromUser(creatorUser, rawHospitalName);
    if (!isPlatformAdminReq(req)) {
      const existingTeam = await findExistingHospitalTeam(db, myHospital);
      if (existingTeam) {
        return res.status(409).json({
          code: "HOSPITAL_TEAM_EXISTS",
          error: `${existingTeam.hospitalName || rawHospitalName} already has a team (${existingTeam.teamName}). Request to join it instead.`,
          existingTeam,
        });
      }
    }

    // TEAM-A07 (16 Dec 2026): another hospital with the SAME NAME (other district) already has a team, and
    // old records are still shared by that name → a second team would let its doctors open them. Blocked
    // (platform admin included) until those records are moved to their team or quarantined.
    {
      const sameName = await liveSameNameTeams(db, myHospital.nameKey);
      if (sameName.length > 0 && await legacyNameRecordsExist(db, [rawHospitalName, ...sameName.map((t) => t.hospitalName)])) {
        return res.status(409).json({ code: "LEGACY_RECORDS_REVIEW", error: LEGACY_RECORDS_REVIEW_MESSAGE(rawHospitalName) });
      }
    }

    // TEAM-05: reserve the hospital inside the same transaction that creates the team.
    // Platform admins may create a team for any hospital (support/migration), so they skip the lock;
    // their team is still recorded in the lock docs so doctors cannot create a second one later.
    const platformAdminCreate = isPlatformAdminReq(req);
    const lockRefs = hospitalLockDocIds(myHospital).map((k) => db.collection("hospital_team_locks").doc(k));
    const lockEntry = {
      nameKey: myHospital.nameKey || "",
      district: myHospital.district ? String(myHospital.district) : "",
      directoryId: myHospital.directoryId ? String(myHospital.directoryId) : "",
      hospitalName: rawHospitalName,
      createdByUid: uid,
      createdAt: nowIso(),
    };

    await db.runTransaction(async (tx) => {
      const deadTeamIds = new Set<string>();
      // TEAM-A07 (16 Dec 2026): the privacy check is repeated HERE, on the same reservation doc this create
      // writes. Two doctors of same-name hospitals creating at the same moment both write it, so the second
      // transaction is retried and then sees the first team: it is refused while name-only records exist.
      const sameNameLive: string[] = [];
      for (const lockRef of lockRefs) {
        const lockSnap = await tx.get(lockRef);
        if (!lockSnap.exists) continue;
        const allEntries = lockSnap.data()?.teams && typeof lockSnap.data().teams === "object" ? lockSnap.data().teams : {};
        for (const [otherId, e] of Object.entries<any>(allEntries)) {
          if (otherId === uniqueTeamId || String(e?.nameKey || "") !== String(myHospital.nameKey || "")) continue;
          const h = await tx.get(db.collection("team_members").where("hospitalId", "==", otherId));
          if (h.docs.some((d: any) => isActiveStatus(d.data()?.status))) sameNameLive.push(String(e?.hospitalName || rawHospitalName));
        }
        for (const entry of conflictingLockEntries(myHospital, lockSnap.data())) {
          const holders = await tx.get(db.collection("team_members").where("hospitalId", "==", entry.teamId));
          const live = holders.docs.some((d: any) => isActiveStatus(d.data()?.status));
          if (!live) { deadTeamIds.add(entry.teamId); continue; }
          if (platformAdminCreate) continue;
          const err: any = new Error(`${rawHospitalName} already has a team. Request to join it instead.`);
          err.code = "HOSPITAL_TEAM_EXISTS";
          err.teamId = entry.teamId;
          throw err;
        }
      }
      if (sameNameLive.length > 0 && await legacyNameRecordsExist(db, [rawHospitalName, ...sameNameLive])) {
        const err: any = new Error(LEGACY_RECORDS_REVIEW_MESSAGE(rawHospitalName));
        err.code = "LEGACY_RECORDS_REVIEW";
        throw err;
      }

      const existingSnap = await tx.get(memberRef);
      if (existingSnap.exists) {
        const existing = existingSnap.data()!;
        // Requirement G.7: Protect team creation against overwriting existing memberships
        if (isActiveStatus(existing.status)) {
          throw new Error("You already have an active hospital team membership. Leave your current team before creating a new workspace.");
        }
        if (existing.status === "pending_approval") {
          throw new Error("You currently have a pending join request for another team. Cancel that request before creating a new workspace.");
        }
      }

      const now = nowIso();

      // 1. Canonical team/workspace record (unverified by default)
      tx.set(teamRef, {
        id: uniqueTeamId,
        teamName: cleanTeamName,
        hospitalName: rawHospitalName,
        // Hospital identity for the one-team-per-hospital check (server/services/hospitalTeamMatch.ts)
        hospitalNameKey: myHospital.nameKey || hospitalKey(rawHospitalName),
        hospitalDirectoryId: myHospital.directoryId || null,
        district: myHospital.district || null,
        department: cleanDepartment,
        erPhysicalBedCapacity: parsedBedCapacity,
        createdByUid: uid,
        createdByEmail: userEmail,
        createdAt: now,
        updatedAt: now,
        verificationStatus: "unverified",
        isInstitutionallyVerified: false,
        activeInviteToken: null,
        activeInviteExpiresAt: null
      });

      // 2. Creator becomes first Team Admin while preserving their professional role!
      tx.set(memberRef, {
        id: uid,
        uid: uid,
        email: userEmail,
        name: req.user!.name || userEmail.split("@")[0],
        teamId: uniqueTeamId,
        hospitalId: uniqueTeamId,
        hospitalName: rawHospitalName,
        hospital: rawHospitalName,
        teamName: cleanTeamName,
        department: cleanDepartment,
        role: creatorClinicalRole,
        isTeamAdmin: true,
        teamRole: "admin",
        status: "active",
        verificationStatus: "unverified",
        membershipVerified: AUTO_VERIFY_SELF_SERVE_TEAMS,
        joinedAt: now, 
        createdAt: now,
        updatedAt: now,
        requestProvenance: "create_team",
        // P1-5 (15 Dec 2026): "" = shift not set yet (the team sets its own shift short forms first).
        shift: ""
      });

      // 3. User document update (do not elevate to hospital team premium!)
      // TEAM-01: mirror the creator's designation into users.role so screens that still read the
      // legacy field show the right designation. Authority never comes from users.role.
      tx.set(userRef, {
        role: creatorClinicalRole,
        hospital: rawHospitalName,
        hospitalId: uniqueTeamId,
        hospitalName: rawHospitalName,
        teamId: uniqueTeamId,
        teamName: cleanTeamName,
        department: cleanDepartment,
        erPhysicalBedCapacity: parsedBedCapacity,
        isTeamAdmin: true,
        teamRole: "admin",
        updatedAt: now
      }, { merge: true });

      // 4. Initial bed capacity in hospital_shifts
      tx.set(shiftRef, {
        id: uniqueTeamId,
        hospitalId: uniqueTeamId,
        hospital: rawHospitalName,
        teamName: cleanTeamName,
        erPhysicalBedCapacity: parsedBedCapacity,
        updatedAt: now,
        updatedByUid: uid,
        updatedByEmail: userEmail
      }, { merge: true });

      // 4b. TEAM-05: hospital reservation — add this team, drop reserved teams that have no active members.
      for (const lockRef of lockRefs) {
        const teamsPatch: any = { [uniqueTeamId]: lockEntry };
        deadTeamIds.forEach((id) => { teamsPatch[id] = FieldValue.delete(); });
        tx.set(lockRef, { teams: teamsPatch, updatedAt: now }, { merge: true });
      }

      // 5. Audit log
      const auditRef = db.collection("teamAuditLog").doc();
      tx.set(auditRef, {
        id: auditRef.id,
        eventType: "TEAM_CREATED",
        actorUid: uid,
        actorEmail: userEmail,
        actorRole: creatorClinicalRole,
        isTeamAdmin: true,
        teamId: uniqueTeamId,
        hospitalId: uniqueTeamId,
        hospitalName: rawHospitalName,
        teamName: cleanTeamName,
        createdAt: now
      });
    });

    return res.status(200).json({
      success: true,
      message: "Your team has been created.",
      teamId: uniqueTeamId,
      hospitalId: uniqueTeamId,
      hospitalName: rawHospitalName,
      teamName: cleanTeamName,
      department: cleanDepartment,
      role: creatorClinicalRole,
      isTeamAdmin: true,
      verificationStatus: "unverified"
    });
  } catch (error: any) {
    if (error?.code === "LEGACY_RECORDS_REVIEW") {
      return res.status(409).json({ code: "LEGACY_RECORDS_REVIEW", error: error.message });
    }
    if (error?.code === "HOSPITAL_TEAM_EXISTS") {
      return res.status(409).json({
        code: "HOSPITAL_TEAM_EXISTS",
        error: error.message,
        existingTeam: { teamId: error.teamId }
      });
    }
    return res.status(400).json({ error: error.message || "Failed to create team workspace." });
  }
};
// ── POST /activate-waiting-teams ─────────────────────────────────────
// Platform admin only. Teams created before the Teams launch were saved as "waiting" (membershipVerified: false),
// so their members never loaded. This turns them on. It never touches the institution badge (verificationStatus).
// Without { confirm: true } it only counts and changes nothing.
/** Every spelling of an active member's status found in saved data. */
const ACTIVE_STATUS_SPELLINGS = ["active", "Active", "ACTIVE", "active (joined)", "Active (Joined)", "Active (joined)", "ACTIVE (JOINED)"];
/** The only spellings firestore.rules accept as an active member (checkActiveMember and friends). */
const RULES_ACTIVE_STATUSES = ["active", "Active (Joined)"];

router.post("/activate-waiting-teams", async (req: AuthRequest, res) => {
  try {
    if (!isPlatformAdminReq(req)) {
      return res.status(403).json({ error: "Only the platform administrator (varahgrp@gmail.com) can activate waiting teams." });
    }
    // Active members whose access flag is false OR missing. (A Firestore "== false" query skips members
    // that have no flag at all, and the rules treat a missing flag as false, so those were left locked.)
    // Status is saved in several spellings ("active (joined)", "Active (Joined)", "Active"...), so match them all.
    const snap = await db.collection("team_members").where("status", "in", ACTIVE_STATUS_SPELLINGS).get();
    const waiting = snap.docs.filter((d) => d.data().membershipVerified !== true || !RULES_ACTIVE_STATUSES.includes(String(d.data().status)));
    const teams = new Set(waiting.map((d) => String(d.data().hospitalId || d.data().teamId || d.data().hospital || "")));
    if (req.body?.confirm !== true) {
      return res.json({ dryRun: true, waitingMembers: waiting.length, waitingTeams: teams.size });
    }
    const now = nowIso();
    for (let i = 0; i < waiting.length; i += 400) {
      const batch = db.batch();
      waiting.slice(i, i + 400).forEach((d) => {
        const status = String(d.data().status);
        batch.update(d.ref, {
          membershipVerified: true,
          // The Firestore rules accept only these two spellings; anything else would stay locked even when switched on.
          ...(RULES_ACTIVE_STATUSES.includes(status) ? {} : { status: "active" }),
          updatedAt: now,
        });
      });
      await batch.commit();
    }
    return res.json({ dryRun: false, activatedMembers: waiting.length, activatedTeams: teams.size });
  } catch (error: any) {
    console.error("Error activating waiting teams:", error);
    return res.status(500).json({ error: error.message || "Failed to activate waiting teams." });
  }
});
// ── Rota shifts: publish (admin or rota manager) and my-shifts (any member) ──
// Shifts are stored by the server (admin SDK), so firestore.rules are not touched.
// Doctors read only their own shifts through GET /rota/my-shifts.
/**
 * Rota preview + publish (Rota Part 1 corrections, 3 Dec 2026).
 *  ROTA-10: preview has its OWN route (/rota/preview) that never writes anything — an older server without
 *           it answers 404 instead of saving.
 *  ROTA-11: default is add / update only. "replace" needs an explicit date range, every duty in the file
 *           inside it, and no unmatched rows; only then are duties on those dates that are not in the file
 *           cancelled (kept for history).
 *  ROTA-15: publisher and recipients must be active AND verified members; the send carries the revision
 *           the preview showed and is refused if the team's rota changed since; everything is written in ONE
 *           transaction (all or nothing), so two admins cannot half-overwrite each other.
 */
const rotaDeps = { isTeamAdmin, isActiveStatus, now: nowIso };
async function rotaCaller(req: AuthRequest) {
  const snap = await getDocWithRestFallback("team_members", req.user!.uid, req.headers.authorization);
  return snap.exists ? snap.data : null;
}

// ROTA-10: preview — reads only, never writes.
router.post("/rota/preview", async (req: AuthRequest, res) => {
  try {
    const out = await runRotaPreview(db, req.user!.uid, await rotaCaller(req), req.body, rotaDeps);
    return res.status(out.status).json(out.body);
  } catch (error: any) {
    console.error("Error previewing rota:", error);
    return res.status(500).json({ error: "Could not check the rota. Please try again." });
  }
});

router.post("/rota/publish", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const out = await runRotaPublish(db, uid, await rotaCaller(req), req.body, rotaDeps);
    if (out.status === 200 && out.plan) {
      const plan = out.plan;
      db.collection("teamAuditLog").doc().set({
        eventType: "ROTA_PUBLISHED",
        actorUid: uid,
        actorEmail: (req.user?.email || "").trim().toLowerCase(),
        teamId: out.teamId,
        saved: plan.counts.new + plan.counts.changed + plan.counts.moved,
        unchanged: plan.counts.unchanged,
        cancelled: plan.counts.cancelled + plan.counts.moved,
        replaceRange: out.replaceRange || null,
        skipped: out.skipped || 0,
        createdAt: nowIso(),
      }).catch(() => {});
      // Part 2B: one saved notification per affected doctor (deterministic ids — retries never duplicate).
      try {
        const roster = out.roster || new Map<string, string>();
        const events = buildRotaEvents({
          plan, teamId: String(out.teamId), teamName: String(out.teamName || "Your team"), publishedAt: String(out.publishedAt),
          existing: out.existing || [], uidOf: (email) => roster.get(email) || "",
        });
        await saveEvents(db, events);
      } catch (e) { console.error("Rota notifications failed (rota itself was saved):", e); }
    }
    return res.status(out.status).json(out.body);
  } catch (error: any) {
    console.error("Error publishing rota:", error);
    return res.status(500).json({ error: "Could not save the rota. Nothing was changed — please try again." });
  }
});

/**
 * Rota Part 2A: the team's ACTIVE duties between two IST dates (max 62 days) for the rota planner.
 * Any active verified member can view; only Team Admin / HOD / Rota Manager can change (via preview + publish).
 */
router.get("/rota/duties", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const meSnap = await db.collection("team_members").doc(uid).get();
    const me = meSnap.exists ? meSnap.data() || {} : null;
    const teamId = me && isActiveStatus(me.status) && me.membershipVerified === true ? memberTeamId(me) : "";
    if (!teamId) return res.status(403).json({ error: "Join a team to see the rota." });
    const from = String(req.query.from || ""), to = String(req.query.to || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return res.status(400).json({ error: "Choose valid dates." });
    const startMs = Date.parse(`${from}T00:00:00+05:30`), endMs = Date.parse(`${to}T00:00:00+05:30`) + 86400000;
    if ((endMs - startMs) / 86400000 > 62) return res.status(400).json({ error: "Show at most 62 days at a time." });
    const snap = await db.collection("rota_shifts").where("teamId", "==", teamId).get();
    const duties = snap.docs.map((d) => d.data() as any)
      .filter((d) => d.status !== "cancelled")
      .filter((d) => Date.parse(String(d.endIso)) > startMs && Date.parse(String(d.startIso)) < endMs) // overlaps the range (overnight / month edges included)
      .sort((a, b) => Date.parse(String(a.startIso)) - Date.parse(String(b.startIso)))
      .map((d) => ({ id: String(d.id), doctorEmail: String(d.doctorEmail || ""), doctorUid: String(d.doctorUid || ""), shiftType: String(d.shiftType || "Shift"), startIso: String(d.startIso), endIso: String(d.endIso) }));
    return res.json({ duties, teamId, canEdit: canOverrideDuty(me) });
  } catch (error: any) {
    console.error("Error loading team duties:", error);
    return res.status(500).json({ error: "Could not load the rota." });
  }
});

/**
 * Part 2C — optional Google Calendar links. ErMate's rota stays the source of truth; for each duty we remember
 * which Google Calendar event (in whose calendar) belongs to it, which version of the duty it shows, and whether
 * the last sync worked — so a re-send UPDATES or CANCELS that event instead of inviting again, and failed
 * invites can be retried. Team Admin / HOD / Rota Manager only. Calendar calls themselves run in the admin's
 * browser with their own Google sign-in; the server only keeps the links.
 */
const calLinkId = (teamId: string, assignmentId: string, owner: string) => createHash("sha256").update(`${teamId}|${assignmentId}|${owner}`).digest("hex").slice(0, 40);
async function rotaEditor(uid: string) {
  const snap = await db.collection("team_members").doc(uid).get();
  const me = snap.exists ? snap.data() || {} : null;
  const ok = !!me && isActiveStatus(me.status) && me.membershipVerified === true && canOverrideDuty(me);
  return ok ? memberTeamId(me) : "";
}

router.get("/rota/calendar-links", async (req: AuthRequest, res) => {
  try {
    const teamId = await rotaEditor(req.user!.uid);
    if (!teamId) return res.status(403).json({ error: "Only the Team Admin, HOD or Rota Manager can sync Google Calendar." });
    const owner = String(req.query.owner || "").trim().toLowerCase();
    const from = String(req.query.from || ""), to = String(req.query.to || "");
    if (!owner || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return res.status(400).json({ error: "Choose valid dates." });
    const startMs = Date.parse(`${from}T00:00:00+05:30`) - 86400000, endMs = Date.parse(`${to}T00:00:00+05:30`) + 2 * 86400000;
    const snap = await db.collection("rota_calendar_links").where("teamId", "==", teamId).get();
    const all = snap.docs.map((d) => d.data() as any);
    const otherOwners = [...new Set(all.filter((l) => l.calendarOwner !== owner && l.status === "ok").map((l) => String(l.calendarOwner)))];
    const mine = all.filter((l) => l.calendarOwner === owner && Date.parse(String(l.startIso)) >= startMs && Date.parse(String(l.startIso)) < endMs);
    // the duty's CURRENT state for each link (it may have been moved out of these dates, given away or cancelled)
    const dutySnaps = mine.length ? await db.getAll(...mine.map((l) => db.collection("rota_shifts").doc(String(l.assignmentId)))) : [];
    const links = mine.map((l, i) => {
      const d = dutySnaps[i]?.exists ? (dutySnaps[i].data() as any) : null;
      const active = !!d && d.teamId === teamId && d.status !== "cancelled";
      return {
        assignmentId: l.assignmentId, eventId: l.eventId || "", version: l.version || "", status: l.status || "",
        duty: active ? { id: String(d.id), doctorEmail: String(d.doctorEmail || ""), shiftType: String(d.shiftType || ""), startIso: String(d.startIso), endIso: String(d.endIso) } : null,
      };
    });
    return res.json({ links, otherOwners });
  } catch (error: any) {
    console.error("Error loading calendar links:", error);
    return res.status(500).json({ error: "Could not load Calendar links." });
  }
});

router.post("/rota/calendar-links", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const teamId = await rotaEditor(uid);
    if (!teamId) return res.status(403).json({ error: "Only the Team Admin, HOD or Rota Manager can sync Google Calendar." });
    const owner = String(req.body?.owner || "").trim().toLowerCase();
    const links = Array.isArray(req.body?.links) ? req.body.links.slice(0, 400) : [];
    if (!owner || owner.length > 200) return res.status(400).json({ error: "Calendar account missing." });
    const ids = [...new Set(links.map((l: any) => String(l?.assignmentId || "")).filter((x: string) => /^[a-f0-9]{8,64}$/i.test(x)))] as string[];
    const snaps = ids.length ? await db.getAll(...ids.map((id) => db.collection("rota_shifts").doc(id))) : [];
    const mineTeam = new Map<string, any>();
    snaps.forEach((s) => { if (s.exists && (s.data() as any).teamId === teamId) mineTeam.set(s.id, s.data()); });
    const at = nowIso();
    const batch = db.batch();
    let saved = 0;
    for (const l of links) {
      const aid = String(l?.assignmentId || "");
      const duty = mineTeam.get(aid);
      if (!duty) continue; // only this team's duties
      const status = ["ok", "failed", "deleted"].includes(String(l?.status)) ? String(l.status) : "failed";
      batch.set(db.collection("rota_calendar_links").doc(calLinkId(teamId, aid, owner)), {
        teamId, assignmentId: aid, calendarOwner: owner, calendarId: "primary",
        eventId: String(l?.eventId || "").slice(0, 1024),
        version: String(l?.version || "").slice(0, 300),
        status, error: String(l?.error || "").slice(0, 300),
        startIso: String(l?.startIso || duty.startIso || ""),
        updatedAt: at, updatedBy: uid,
      }, { merge: true });
      saved++;
    }
    if (saved) await batch.commit();
    return res.json({ success: true, saved });
  } catch (error: any) {
    console.error("Error saving calendar links:", error);
    return res.status(500).json({ error: "Could not save Calendar links." });
  }
});

/**
 * 4 Dec 2026 — universal rota reading: what this team's rota short forms mean (beyond the short forms kept on
 * each shift) and which rota name is which team member. Saved by the Team Admin / HOD / Rota Manager on the
 * upload check screen so next month's rota reads the same way. Any active verified member can read it.
 */
const ROTA_CODE_RE = /^[A-Z0-9]{1,12}$/;
router.get("/rota/settings", async (req: AuthRequest, res) => {
  try {
    const snap = await db.collection("team_members").doc(req.user!.uid).get();
    const me = snap.exists ? snap.data() || {} : null;
    const teamId = me && isActiveStatus(me.status) && me.membershipVerified === true ? memberTeamId(me) : "";
    if (!teamId) return res.status(403).json({ error: "Join a team first." });
    const doc = await db.collection("rota_settings").doc(teamId).get();
    const d: any = doc.exists ? doc.data() : {};
    return res.json({ codes: d.codes || {}, aliases: d.aliases || {} });
  } catch (error: any) {
    console.error("Error loading rota settings:", error);
    return res.status(500).json({ error: "Could not load rota settings." });
  }
});

router.post("/rota/settings", async (req: AuthRequest, res) => {
  try {
    const teamId = await rotaEditor(req.user!.uid);
    if (!teamId) return res.status(403).json({ error: "Only the Team Admin, HOD or Rota Manager can change this." });
    const inCodes = req.body?.codes && typeof req.body.codes === "object" ? req.body.codes : {};
    const inAliases = req.body?.aliases && typeof req.body.aliases === "object" ? req.body.aliases : {};
    const codes: Record<string, string> = {};
    for (const [k, v] of Object.entries(inCodes).slice(0, 200)) {
      const code = String(k).toUpperCase().replace(/[\s.]/g, "");
      const val = String(v ?? "").slice(0, 60);
      if (ROTA_CODE_RE.test(code) && /^[A-Za-z0-9_-]{1,60}$/.test(val)) codes[code] = val; // a shift id, or "off"
    }
    // a name can only point at an active verified member of THIS team ("" = not in team)
    const membersSnap = await db.collection("team_members").where("hospitalId", "==", teamId).get();
    const emails = new Set(membersSnap.docs.map((d) => d.data()).filter((m) => isActiveStatus(m.status) && m.membershipVerified === true && m.email).map((m) => String(m.email).toLowerCase()));
    const aliases: Record<string, string> = {};
    for (const [k, v] of Object.entries(inAliases).slice(0, 300)) {
      const key = String(k).toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
      const email = String(v ?? "").toLowerCase().trim();
      if (key && (email === "" || emails.has(email))) aliases[key] = email;
    }
    const ref = db.collection("rota_settings").doc(teamId);
    await db.runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      const d: any = cur.exists ? cur.data() : {};
      tx.set(ref, { teamId, codes: { ...(d.codes || {}), ...codes }, aliases: { ...(d.aliases || {}), ...aliases }, updatedAt: nowIso(), updatedBy: req.user!.uid }, { merge: true });
    });
    return res.json({ success: true, saved: { codes: Object.keys(codes).length, aliases: Object.keys(aliases).length } });
  } catch (error: any) {
    console.error("Error saving rota settings:", error);
    return res.status(500).json({ error: "Could not save." });
  }
});

router.get("/rota/my-shifts", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = String(req.user?.email || "").trim().toLowerCase();
    // ROTA-04 (3 Dec 2026): only duties of the team the doctor is in NOW (active, verified membership).
    // A doctor who left a team no longer gets that team's reminders.
    const meSnap = await db.collection("team_members").doc(uid).get();
    const me = meSnap.exists ? meSnap.data() || {} : null;
    const myTeamId = me && isActiveStatus(me.status) && me.membershipVerified === true ? memberTeamId(me) : "";
    if (!email || !myTeamId) return res.json({ shifts: [], latestPublishedAt: "" });
    const snap = await db.collection("rota_shifts").where("doctorEmail", "==", email).get();
    const cutoff = Date.now() - 60 * 60 * 1000; // keep shifts that ended in the last hour or are still to come
    const mine = snap.docs.map((d) => d.data())
      .filter((s) => String(s.teamId || "") === myTeamId)
      .filter((s) => !s.doctorUid || s.doctorUid === uid); // ROTA-15: duties carry the doctor's uid
    const shifts = mine
      .filter((s) => s.status !== "cancelled")
      .filter((s) => Date.parse(String(s.endIso)) >= cutoff)
      .sort((a, b) => Date.parse(String(a.startIso)) - Date.parse(String(b.startIso)))
      .slice(0, 60)
      .map((s) => ({
        id: String(s.id),
        shiftType: String(s.shiftType || "Shift"),
        startIso: String(s.startIso),
        endIso: String(s.endIso),
        teamName: String(s.teamName || ""),
        publishedAt: String(s.publishedAt || ""),
      }));
    // A cancelled or moved upcoming duty also counts as a rota change (so the doctor is told).
    const latestPublishedAt = mine
      .filter((s) => Date.parse(String(s.endIso)) >= cutoff)
      .reduce((m, s) => (String(s.publishedAt || "") > m ? String(s.publishedAt || "") : m), "");
    return res.json({ shifts, latestPublishedAt, teamId: myTeamId });
  } catch (error: any) {
    console.error("Error loading my shifts:", error);
    return res.status(500).json({ error: "Could not load your shifts." });
  }
});


/**
 * Duty board (Rota Part 2 · Step 3). Scheduled (published rota) and actual (doctor's own check-in) are shown
 * side by side; being scheduled never marks anyone present. Any active verified member of the team can view.
 * Overrides (Team Admin / HOD / Rota Manager) change only the board display, with reason + expiry + audit.
 */
async function dutyBoardCaller(uid: string) {
  const snap = await db.collection("team_members").doc(uid).get();
  const me = snap.exists ? snap.data() || {} : null;
  const teamId = me && isActiveStatus(me.status) && me.membershipVerified === true ? memberTeamId(me) : "";
  return { me, teamId };
}
// TEAM-A01 (16 Dec 2026): admin / HOD / Rota Manager power needs an active, APPROVED membership in one clear team.
const canOverrideDuty = (m: any) => !!m && isActiveStatus(m.status) && m.membershipVerified === true && memberTeamId(m) !== ""
  && (isTeamAdmin(m) || m?.isRotaManager === true || m?.rotaManager === true);
const overrideDocId = (teamId: string, uid: string) => `${teamId}__${uid}`.replace(/\//g, "_");

router.get("/duty-board", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const { me, teamId } = await dutyBoardCaller(uid);
    if (!teamId) return res.status(403).json({ error: "Join a team to see the duty board." });
    const now = Date.now();
    const [membersSnap, dutiesSnap, overridesSnap] = await Promise.all([
      db.collection("team_members").where("hospitalId", "==", teamId).get(),
      db.collection("rota_shifts").where("teamId", "==", teamId).get(),
      db.collection("team_duty_overrides").where("teamId", "==", teamId).get(),
    ]);
    const members = membersSnap.docs
      .map((d) => ({ uid: d.id, ...(d.data() as any) }))
      .filter((m) => isActiveStatus(m.status) && m.membershipVerified === true)
      .map((m) => ({ uid: m.uid, name: String(m.name || m.displayName || m.email || ""), email: String(m.email || ""), designation: String(m.displayRole || m.designation || m.role || "") }));
    const windowStart = now - 24 * 3600_000, windowEnd = now + 24 * 3600_000;
    const duties = dutiesSnap.docs.map((d) => d.data() as any)
      .filter((d) => Date.parse(String(d.endIso)) >= windowStart && Date.parse(String(d.startIso)) <= windowEnd)
      .map((d) => ({ id: String(d.id), doctorUid: String(d.doctorUid || ""), doctorEmail: String(d.doctorEmail || ""), shiftType: String(d.shiftType || "Shift"), startIso: String(d.startIso), endIso: String(d.endIso), status: String(d.status || "active"), teamId: String(d.teamId || "") }));
    const sessionSnaps = members.length ? await db.getAll(...members.map((m) => db.collection("users").doc(m.uid).collection("meta").doc("activeDutySession"))) : [];
    const sessions: Record<string, any> = {};
    sessionSnaps.forEach((sn, i) => {
      const d = sn.exists ? (sn.data() as any) : null;
      // only what the board needs — no clinical data
      sessions[members[i].uid] = d ? { status: d.status, start: d.start, end: d.end, startedAt: d.startedAt, endedAt: d.endedAt ?? null, hospitalId: d.hospitalId || "" } : null;
    });
    const overrides = overridesSnap.docs.map((d) => d.data() as any);
    const board = computeDutyBoard({ teamId, now, members, duties, sessions, overrides });
    return res.json({ ...board, canOverride: canOverrideDuty(me), timeZone: "Asia/Kolkata" });
  } catch (error: any) {
    console.error("Error loading duty board:", error);
    return res.status(500).json({ error: "Could not load the duty board." });
  }
});

router.post("/duty-board/override", async (req: AuthRequest, res) => {
  // TEAM-A12 (15 Dec 2026): the caller's permission, the doctor's membership, the override and its
  // audit entry are checked and written in ONE transaction — never an override without its log.
  try {
    const uid = req.user!.uid;
    const now = Date.now();
    const problem = checkOverride(req.body, now);
    const targetUid = String(req.body?.uid || "").trim();
    const callerRef = db.collection("team_members").doc(uid);
    const targetRef = targetUid ? db.collection("team_members").doc(targetUid) : null;
    const auditRef = db.collection("teamAuditLog").doc();

    const record = await db.runTransaction(async (tx) => {
      const callerSnap = await tx.get(callerRef);
      const me = callerSnap.exists ? callerSnap.data() || {} : null;
      const teamId = me && isActiveStatus(me.status) && me.membershipVerified === true ? memberTeamId(me) : "";
      if (!teamId || !canOverrideDuty(me)) throw Object.assign(new Error("Only the Team Admin, HOD or Rota Manager can change the duty board."), { http: 403 });
      const tSnap = targetRef ? await tx.get(targetRef) : null;
      const target = tSnap?.exists ? tSnap.data() || {} : null;
      if (!target || memberTeamId(target) !== teamId || !isActiveStatus(target.status) || target.membershipVerified !== true) {
        throw Object.assign(new Error("That doctor is not an active member of your team."), { http: 400 });
      }
      if (problem) throw Object.assign(new Error(problem), { http: 400 });
      const rec = {
        teamId, uid: targetUid,
        status: String(req.body.status),
        reason: String(req.body.reason).trim(),
        byUid: uid, byName: String(me?.name || me?.displayName || req.user?.email || "").slice(0, 80),
        setAt: new Date(now).toISOString(),
        expiresAt: new Date(Date.parse(String(req.body.expiresAt))).toISOString(),
      };
      tx.set(db.collection("team_duty_overrides").doc(overrideDocId(teamId, targetUid)), rec);
      tx.set(auditRef, { eventType: "DUTY_OVERRIDE_SET", actorUid: uid, teamId, targetUid, status: rec.status, reason: rec.reason, expiresAt: rec.expiresAt, createdAt: rec.setAt });
      return rec;
    });
    return res.json({ success: true, override: record });
  } catch (error: any) {
    if (error?.http) return res.status(error.http).json({ error: error.message });
    console.error("Error setting duty override:", error);
    return res.status(500).json({ error: "Could not save. Please try again." });
  }
});

router.post("/duty-board/override/clear", async (req: AuthRequest, res) => {
  // TEAM-A12: permission check, delete and audit entry in ONE transaction.
  try {
    const uid = req.user!.uid;
    const targetUid = String(req.body?.uid || "").trim();
    if (!targetUid) return res.status(400).json({ error: "Choose a doctor." });
    const callerRef = db.collection("team_members").doc(uid);
    const auditRef = db.collection("teamAuditLog").doc();
    await db.runTransaction(async (tx) => {
      const callerSnap = await tx.get(callerRef);
      const me = callerSnap.exists ? callerSnap.data() || {} : null;
      const teamId = me && isActiveStatus(me.status) && me.membershipVerified === true ? memberTeamId(me) : "";
      if (!teamId || !canOverrideDuty(me)) throw Object.assign(new Error("Only the Team Admin, HOD or Rota Manager can change the duty board."), { http: 403 });
      tx.delete(db.collection("team_duty_overrides").doc(overrideDocId(teamId, targetUid)));
      tx.set(auditRef, { eventType: "DUTY_OVERRIDE_CLEARED", actorUid: uid, teamId, targetUid, createdAt: new Date().toISOString() });
    });
    return res.json({ success: true });
  } catch (error: any) {
    if (error?.http) return res.status(error.http).json({ error: error.message });
    console.error("Error clearing duty override:", error);
    return res.status(500).json({ error: "Could not save. Please try again." });
  }
});

/**
 * Part 2B — saved notifications (in-app). The signed-in doctor's own history only.
 */
router.get("/notifications", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const snap = await db.collection("user_notifications").doc(uid).collection("items").orderBy("createdAt", "desc").limit(50).get();
    const items = snap.docs.map((d) => {
      const x = d.data() as any;
      return { id: d.id, kind: x.kind, title: x.title, message: x.message, link: x.link || "team", severity: x.severity || "info", createdAt: x.createdAt, read: !!x.readAt };
    });
    const prefsSnap = await db.collection("notification_prefs").doc(uid).get();
    return res.json({ items, unread: items.filter((i) => !i.read).length, prefs: cleanPrefs(prefsSnap.exists ? prefsSnap.data() : DEFAULT_PREFS) });
  } catch (error: any) {
    console.error("Error loading notifications:", error);
    return res.status(500).json({ error: "Could not load notifications." });
  }
});

router.post("/notifications/read", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const col = db.collection("user_notifications").doc(uid).collection("items");
    const at = nowIso();
    let ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter((x: string) => /^[a-f0-9]{8,64}$/i.test(x)).slice(0, 100) : [];
    if (req.body?.all === true) {
      const snap = await col.orderBy("createdAt", "desc").limit(100).get();
      ids = snap.docs.filter((d) => !(d.data() as any).readAt).map((d) => d.id);
    }
    if (ids.length) {
      const snaps = await db.getAll(...ids.map((id) => col.doc(id)));
      ids = snaps.filter((x) => x.exists).map((x) => x.id); // only the doctor's real notifications
    }
    if (ids.length) {
      const batch = db.batch();
      ids.forEach((id) => batch.set(col.doc(id), { readAt: at }, { merge: true }));
      await batch.commit();
    }
    return res.json({ success: true, marked: ids.length });
  } catch (error: any) {
    console.error("Error marking notifications read:", error);
    return res.status(500).json({ error: "Could not save." });
  }
});

router.post("/notifications/prefs", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const prefs = cleanPrefs(req.body);
    await db.collection("notification_prefs").doc(uid).set({ ...prefs, updatedAt: nowIso() });
    return res.json({ success: true, prefs });
  } catch (error: any) {
    console.error("Error saving notification settings:", error);
    return res.status(500).json({ error: "Could not save." });
  }
});

/** Teams Beta (4 Dec 2026): "Report an issue" → platform admin's Activity feed. Text only, capped, no clinical data asked. */
router.post("/report-issue", async (req: AuthRequest, res) => {
  try {
    const text = String(req.body?.text || "").trim().slice(0, 1000);
    if (text.length < 5) return res.status(400).json({ error: "Tell us a little more." });
    const me = await db.collection("team_members").doc(req.user!.uid).get();
    const m = me.exists ? me.data()! : {};
    await db.collection("teamAuditLog").doc().set({
      eventType: "TEAM_ISSUE_REPORTED", actorUid: req.user!.uid, actorEmail: (req.user!.email || "").toLowerCase(),
      teamId: String(m.teamId || m.hospitalId || ""), teamName: String(m.teamName || m.hospitalName || ""),
      text, page: String(req.body?.page || "").slice(0, 40), createdAt: nowIso(),
    });
    return res.json({ success: true });
  } catch (error: any) {
    console.error("Error saving issue report:", error?.message || error);
    return res.status(500).json({ error: "Could not send." });
  }
});

router.post("/create-team", handleCreateTeam);

// ── GET /hospital-team ───────────────────────────────────────────────────────
// Does the doctor's hospital (from their profile) already have a team? Used by the
// "Work as a team" screens to offer "Request to join" instead of "Create team".
// Returns only the team's name, hospital and active member count — no member details.
router.get("/hospital-team", async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const userSnap = await db.collection("users").doc(uid).get();
    const user = userSnap.exists ? userSnap.data()! : {};
    const memberSnap = await db.collection("team_members").doc(uid).get();
    const member = memberSnap.exists ? memberSnap.data()! : null;
    const existingTeam = await findExistingHospitalTeam(db, identityFromUser(user));
    return res.json({
      success: true,
      existingTeam,
      alreadyMember: !!(member && existingTeam && (member.teamId || member.hospitalId) === existingTeam.teamId && isActiveStatus(member.status)),
      pendingForThisTeam: !!(member && existingTeam && (member.teamId || member.hospitalId) === existingTeam.teamId && member.status === "pending_approval"),
    });
  } catch (error: any) {
    console.error("[Team] hospital-team lookup failed:", error?.message || error);
    return res.status(500).json({ error: "Could not check for your hospital's team." });
  }
});
router.post("/create-workspace", handleCreateTeam);

export default router;