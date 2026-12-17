// R25 persistence: use the existing hospital handovers collection and owner-only
// handover sheet for a confirmed Firestore clock sample. No client clock fallback.
import { collection, doc, getDocFromServer, getDocsFromServer, query, runTransaction, serverTimestamp, setDoc, where } from "firebase/firestore";
import { auth, db } from "../firebase";
import { buildHandoverAcknowledgment, newHandoverLogId, type HandoverClinician, type VersionedHandoverRecord } from "./handoverLog";
import type { HandoverRecord } from "../types";

function assertSession(uid: string) {
  if (!uid || auth.currentUser?.uid !== uid) throw new Error("Your authenticated session changed.");
}
function verifiedMember(uid: string, member: Record<string, any>) {
  const hospital = String(member.hospitalId || member.hospital || "").trim();
  const status = member.status;
  if (!hospital || member.membershipVerified !== true || !["active", "Active (Joined)"].includes(status) ||
      (member.teamId && member.hospitalId && member.teamId !== member.hospitalId) ||
      (member.uid && member.uid !== uid)) throw new Error("An active verified hospital membership is required.");
  const clinician: HandoverClinician = { uid, name: String(member.name || "").trim(), email: String(member.email || "").trim().toLowerCase() };
  return { clinician, hospital, canonicalHospital: Boolean(member.hospitalId) };
}

export async function resolveHandoverRecipient(senderUid: string, recipientEmail: string) {
  assertSession(senderUid);
  const self = await getDocFromServer(doc(db, "team_members", senderUid));
  if (!self.exists()) throw new Error("Your hospital membership could not be verified.");
  const sender = verifiedMember(senderUid, self.data());
  const email = recipientEmail.trim().toLowerCase();
  if (!email || email === auth.currentUser?.email?.toLowerCase()) throw new Error("Enter the receiving clinician's registered email.");
  // Canonical teams constrain by hospitalId; legacy teams constrain by hospital.
  const matches = await getDocsFromServer(query(collection(db, "team_members"),
    where(sender.canonicalHospital ? "hospitalId" : "hospital", "==", sender.hospital), where("email", "==", email)));
  assertSession(senderUid);
  if (matches.size !== 1) throw new Error("No unique receiving clinician was found in your verified hospital team.");
  const match = matches.docs[0];
  const recipient = verifiedMember(match.id, match.data());
  if (recipient.hospital !== sender.hospital || recipient.clinician.uid === senderUid || recipient.clinician.email !== email ||
      !recipient.clinician.name) throw new Error("The receiving clinician is not an eligible member of your hospital.");
  return { hospital: sender.hospital, recipient: recipient.clinician };
}

/** The ISO string is derived from a committed Firestore serverTimestamp, not Date.now.
 * A nonce rejects another tab's clock sample. The log itself also stores its exact
 * commit timestamp in a native Firestore Timestamp field. */
export async function getHandoverServerIso(uid: string): Promise<string> {
  assertSession(uid);
  const ref = doc(db, "handover_sheets", uid);
  const nonce = newHandoverLogId();
  await setDoc(ref, { handoverLogClock: { nonce, at: serverTimestamp() } }, { merge: true });
  const saved = await getDocFromServer(ref);
  assertSession(uid);
  const clock = saved.data()?.handoverLogClock;
  if (clock?.nonce !== nonce || !clock.at || typeof clock.at.toDate !== "function") {
    throw new Error("The server clock could not be confirmed. Retry the handover.");
  }
  return clock.at.toDate().toISOString();
}

export async function persistVersionedHandover(record: VersionedHandoverRecord) {
  assertSession(record.senderUid);
  const ref = doc(db, "handovers", record.id);
  await runTransaction(db, async tx => {
    const sender = await tx.get(doc(db, "team_members", record.senderUid));
    const recipient = await tx.get(doc(db, "team_members", record.receivingClinicianUid));
    assertSession(record.senderUid);
    if (!sender.exists() || !recipient.exists() ||
        verifiedMember(record.senderUid, sender.data()).hospital !== record.hospital) throw new Error("Hospital membership changed.");
    const receiving = verifiedMember(record.receivingClinicianUid, recipient.data());
    if (receiving.hospital !== record.hospital || receiving.clinician.email !== record.receivingClinicianEmail) throw new Error("Receiving clinician membership changed.");
    tx.set(ref, { ...record, createdAt: serverTimestamp() });
  });
}

export async function persistHandoverAcknowledgment(expected: VersionedHandoverRecord, actor: HandoverClinician) {
  assertSession(actor.uid);
  const serverIso = await getHandoverServerIso(actor.uid);
  const ref = doc(db, "handovers", expected.id);
  await runTransaction(db, async tx => {
    const found = await tx.get(ref);
    const member = await tx.get(doc(db, "team_members", actor.uid));
    assertSession(actor.uid);
    if (!found.exists() || !member.exists() || verifiedMember(actor.uid, member.data()).hospital !== expected.hospital) {
      throw new Error("The handover or your hospital membership is no longer available.");
    }
    const acknowledgement = buildHandoverAcknowledgment(found.data() as HandoverRecord, expected, actor, serverIso);
    tx.update(ref, { ...acknowledgement, acknowledgedAt: serverTimestamp() });
  });
}
