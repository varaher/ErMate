// R25: a clinical receipt is bound to a reviewed snapshot and designated recipient.
// This is a handover-specific extension of the legacy App HandoverRecord contract.
import type { HandoverRecord } from "../types";
import { markHandoverRowForExport, type HandoverSnapshotState } from "./handoverSnapshot";
import type { HandoverTableRow } from "./handoverCanonical";
import { isBedOnlyName } from "./handoverModel";

export interface HandoverClinician {
  uid: string;
  name: string;
  email: string;
}

export interface VersionedHandoverRecord extends HandoverRecord {
  senderUid: string;
  receivingClinicianUid: string;
  receivingClinicianName: string;
  receivingClinicianEmail: string;
  snapshotId: string;
  snapshotVersion: number;
  snapshotDigest: string;
  acknowledgmentState: "pending" | "acknowledged";
  acknowledgedUid: string | null;
  acknowledgedTime: string;
  hospital: string;
  reviewedPatientIds: string[];
}

const iso = (value: string) => {
  if (!value || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error("A confirmed ISO server timestamp is required.");
  }
  return value;
};

export function newHandoverLogId(): string {
  // No low-entropy or wall-clock fallback. Secure contexts are required.
  return `H-${globalThis.crypto.randomUUID()}`;
}

export function isVersionedHandoverLog(record: HandoverRecord): record is VersionedHandoverRecord {
  const r = record as Partial<VersionedHandoverRecord>;
  return Boolean(r.senderUid && r.receivingClinicianUid && r.receivingClinicianName && r.receivingClinicianEmail &&
    r.snapshotId && Number.isInteger(r.snapshotVersion) && Number(r.snapshotVersion) > 0 &&
    r.snapshotDigest && /^[a-f0-9]{64}$/.test(r.snapshotDigest) &&
    (r.acknowledgmentState === "pending" || r.acknowledgmentState === "acknowledged"));
}

export function assertReviewedForLog(snapshot: HandoverSnapshotState, rows: HandoverTableRow[], senderUid: string): void {
  if (!senderUid || snapshot.ownerUid !== senderUid || snapshot.sourceType !== "registry" ||
      !snapshot.initialized || !snapshot.snapshotId || /-(?:legacy|remote)$/.test(snapshot.snapshotId) || !Number.isInteger(snapshot.version) || snapshot.version < 1 ||
      snapshot.departedRowIds.length || !rows.length ||
      rows.length !== snapshot.rows.length ||
      new Set(rows.map(row => row.id)).size !== rows.length ||
      rows.some(row => !snapshot.rows.some(reviewed => reviewed.id === row.id &&
        JSON.stringify(markHandoverRowForExport(reviewed, snapshot.staleRowIds.includes(row.id))) === JSON.stringify(row)))) {
    throw new Error("Generate and review the current handover sheet before logging it. Changed patients must carry warning marks; resolve departed patients first.");
  }
}

export async function reviewedHandoverDigest(snapshot: HandoverSnapshotState, rows: HandoverTableRow[]): Promise<string> {
  const payload = JSON.stringify({ snapshotId: snapshot.snapshotId, version: snapshot.version, source: snapshot.sourceType, shiftMeta: snapshot.shiftMeta, rows });
  const hash = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

export function formatHandoverLogPatientsText(rows: HandoverTableRow[]): string {
  return rows.map(r => `${r.bed}${!isBedOnlyName(r.name) ? ` ${r.name}` : ""} (${r.triage ? String(r.triage).split(" ")[0] : "Active"} - ${r.diagnosis && !/^not documented$/i.test(r.diagnosis) ? r.diagnosis : r.complaints})${r.reviewWarning ? ` ${r.reviewWarning}` : ""}`).join(", ");
}

export function buildVersionedHandoverRecord(input: {
  id: string; serverIso: string; sender: HandoverClinician; recipient: HandoverClinician;
  hospital: string; snapshot: HandoverSnapshotState; rows: HandoverTableRow[];
  digest: string; patientsText: string;
}): VersionedHandoverRecord {
  const { id, serverIso, sender, recipient, hospital, snapshot, rows, digest, patientsText } = input;
  assertReviewedForLog(snapshot, rows, sender.uid);
  if (!/^H-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
      !sender.email || !sender.name || !recipient.uid || !recipient.name || !recipient.email ||
      sender.uid === recipient.uid || !hospital || snapshot.workspaceScope !== hospital || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error("A distinct receiving clinician, verified hospital and reviewed snapshot are required.");
  }
  return {
    id, senderUid: sender.uid, senderName: sender.name, senderEmail: sender.email,
    receivingClinicianUid: recipient.uid, receivingClinicianName: recipient.name, receivingClinicianEmail: recipient.email,
    timestamp: iso(serverIso), hospital, caseCount: rows.length,
    // A stale receipt always carries the per-patient marks, even if a caller
    // supplies an old summary string. The digest also binds the marked rows.
    patientsText: rows.some(row => row.reviewWarning) ? formatHandoverLogPatientsText(rows) : patientsText,
    snapshotId: snapshot.snapshotId, snapshotVersion: snapshot.version, snapshotDigest: digest,
    reviewedPatientIds: rows.map(row => row.id),
    acknowledgmentState: "pending", acknowledgedUid: null, acknowledgedTime: "",
  };
}

export function canAcknowledgeHandover(record: HandoverRecord, uid: string): boolean {
  return isVersionedHandoverLog(record) && !!uid && record.receivingClinicianUid === uid &&
    record.senderUid !== uid && record.acknowledgmentState === "pending" && !record.acknowledgedBy && !record.acknowledgedUid;
}

export function buildHandoverAcknowledgment(current: HandoverRecord, expected: VersionedHandoverRecord, actor: HandoverClinician, serverIso: string) {
  if (!isVersionedHandoverLog(current) ||
      current.id !== expected.id || current.snapshotId !== expected.snapshotId ||
      current.snapshotVersion !== expected.snapshotVersion || current.snapshotDigest !== expected.snapshotDigest ||
      current.receivingClinicianUid !== expected.receivingClinicianUid ||
      current.receivingClinicianEmail !== expected.receivingClinicianEmail || current.timestamp !== expected.timestamp ||
      current.senderUid !== expected.senderUid || current.hospital !== expected.hospital ||
      !canAcknowledgeHandover(current, actor.uid) || !actor.name) {
    throw new Error("The handover or receiving clinician has changed, or receipt is already recorded.");
  }
  if (Date.parse(iso(serverIso)) < Date.parse(iso(current.timestamp))) throw new Error("Acknowledgment precedes the handover.");
  return { acknowledgmentState: "acknowledged" as const, acknowledgedUid: actor.uid,
    acknowledgedBy: actor.name, acknowledgedTime: serverIso };
}
