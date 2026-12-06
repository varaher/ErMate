import { Router } from "express";
import { requireAuth, type AuthRequest } from "../../src/middleware/auth.ts";
import { db } from "../../src/lib/firebase-admin.ts";
import { buildLogbookEntryFromCase, hasLogbookConfirmation } from "../../src/utils/logbookModel.ts";
import { sanitizeForFirestore } from "../../src/utils/firestoreSanitizer.ts";
import type { LogbookEntry } from "../../src/types.ts";
const router = Router();
// Retain the existing endpoint, but use the same mapper and eligibility rule as direct sync.
router.post("/sync-case", requireAuth, async (req: AuthRequest, res: any) => {
  const uid = req.user?.uid;
  const caseId = req.body?.caseId;
  if (!uid || typeof caseId !== "string" || !/^[A-Za-z0-9_@.\-]+$/.test(caseId) || `${uid}_${caseId}`.length > 128 || caseId.startsWith("trial-")) return res.status(400).json({error:"Invalid case identity"});
  try {
    const result = await db.runTransaction(async tx => {
      const snap = await tx.get(db.collection("cases").doc(caseId));
      if (!snap.exists) return {http:404,body:{error:"Source case unavailable"}};
      const c:any = {...snap.data(),id:snap.id};
      let allowed = c.workspaceType === "individual" && c.ownerUid === uid;
      if (c.workspaceType === "hospital" && typeof c.hospitalId === "string" && c.hospitalId) {
        const member = (await tx.get(db.collection("team_members").doc(uid))).data();
        allowed = Boolean(member && ["active","active (joined)"].includes(String(member.status || "").trim().toLowerCase()) && member.membershipVerified === true && member.hospitalId === c.hospitalId);
      }
      if (!allowed) return {http:403,body:{error:"Unauthorized source case"}};
      if (!hasLogbookConfirmation(c,uid)) return {http:200,body:{status:"ignored",reason:"No eligible reviewed case-sheet save for this clinician"}};
      const entryId = `${uid}_${caseId}`;
      const ref = db.collection("users").doc(uid).collection("logbook").doc(entryId);
      const previous = await tx.get(ref);
      const old = previous.exists ? previous.data() as LogbookEntry : undefined;
      const entry = buildLogbookEntryFromCase(c,uid,old);
      tx.set(ref,sanitizeForFirestore(entry));
      return {http:200,body:{status:"success",entryId}};
    });
    return res.status(result.http).json(result.body);
  } catch (error:any) {
    const isPermissionOrAuthError = [7,16,"permission-denied","unauthenticated"].includes(error?.code) || /PERMISSION_DENIED|UNAUTHENTICATED|Missing or insufficient permissions/.test(String(error?.message || ""));
    if (isPermissionOrAuthError) return res.status(200).json({status:"client_sync_fallback"});
    // No patient details or raw provider error are exposed.
    console.warn("[Logbook] Synchronization failed");
    return res.status(503).json({error:"Logbook sync pending; clinical record is unaffected."});
  }
});
export default router;