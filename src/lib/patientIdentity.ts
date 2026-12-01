/**
 * ErMate does not collect or keep a patient's name or UHID (Neeraj, 26 Nov 2026: "bed number only").
 *
 *  - STORAGE: name and uhid are blanked whenever a case is written (see utils/firestoreSanitizer.ts).
 *  - DISPLAY: when cases are loaded, `patient.name` becomes a bed label ("Bed 4") and `patient.uhid` becomes "",
 *    so every screen, search box, file name and AI prompt shows the bed, never a person. Cases saved earlier with a
 *    name or UHID are cleaned the next time they are saved.
 *  - PRINT: printed sheets leave blank "Name" and "UHID" lines for the doctor to write on paper if the hospital needs them.
 */
export const IDENTITY_BLANK_LINE = "______________________";

interface CaseLike {
  id?: string;
  displayId?: string;
  bedNo?: string | null;
  patient?: { name?: string; uhid?: string; bed?: string; [k: string]: any } | null;
  [k: string]: any;
}

/** "Bed 4", or "Case 1234" while the patient has no bed yet. */
export function bedLabel(c: CaseLike | null | undefined): string {
  if (!c) return "Patient";
  const bed = String(c.bedNo ?? c.patient?.bed ?? "").trim();
  if (bed) return `Bed ${bed}`;
  const ref = String(c.displayId || c.id || "").trim();
  return ref ? `Case ${ref.slice(-5)}` : "Patient";
}

/** Case as the app should hold it in memory: no name, no UHID, bed label in `patient.name`. */
export function withoutIdentity<T extends CaseLike>(c: T): T {
  if (!c || typeof c !== "object" || !c.patient || typeof c.patient !== "object") return c;
  return { ...c, patient: { ...c.patient, name: bedLabel(c), uhid: "" } };
}