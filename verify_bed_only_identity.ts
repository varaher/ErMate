/** Bed number only: no patient name or UHID is stored, shown or printed (Stage 1). */
import fs from "node:fs";
import { bedLabel, withoutIdentity, IDENTITY_BLANK_LINE } from "./src/lib/patientIdentity.ts";
import { sanitizeForFirestore } from "./src/utils/firestoreSanitizer.ts";
import { formatDischargeSummaryText, formatDischargeSummaryHtml } from "./src/utils/dischargeSummaryFormat.ts";
let pass = 0, fail = 0;
const t = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"} ${n}`); };
const rd = (p: string) => fs.readFileSync(p, "utf8");

// labels
t("bed label", bedLabel({ bedNo: "4" }) === "Bed 4" && bedLabel({ patient: { bed: "7B" } }) === "Bed 7B");
t("no bed yet: short case reference, never a person", /^Case /.test(bedLabel({ id: "case-abc12345" })) && bedLabel({}) === "Patient");
const old: any = { id: "c1", bedNo: "4", patient: { name: "Rajesh Kumar", uhid: "UHID-99", age: 54, gender: "Male", presentingComplaint: "Chest pain" } };
const shown = withoutIdentity(old);
t("loading: name becomes the bed label, uhid is empty, the rest is untouched", shown.patient.name === "Bed 4" && shown.patient.uhid === "" && shown.patient.age === 54 && shown.patient.presentingComplaint === "Chest pain");
t("loading never mutates the stored object", old.patient.name === "Rajesh Kumar");
t("loading a case without a patient object is a no-op", withoutIdentity({ id: "x" } as any).id === "x");

// writing
const w: any = sanitizeForFirestore({ id: "c1", patient: { name: "Rajesh Kumar", uhid: "UHID-99", age: 54 }, doctorName: "Dr A" });
t("writing a case blanks name and uhid", w.patient.name === "" && w.patient.uhid === "" && w.patient.age === 54 && w.doctorName === "Dr A");
const w2: any = sanitizeForFirestore({ id: "c1", patient: { name: "Bed 4", age: 54 } });
t("writing keeps other patient fields, and adds none", w2.patient.name === "" && !("uhid" in w2.patient));
t("things that are not cases are unchanged", JSON.stringify(sanitizeForFirestore({ name: "Dr A", uhid: "x" })) === JSON.stringify({ name: "Dr A", uhid: "x" }));
t("undefined fields are still dropped", !("a" in (sanitizeForFirestore({ a: undefined, b: 1 }) as any)));

// forms
const triage = rd("src/components/TriageForm.tsx");
t("triage form has no name or UHID input and does not take a name from dictation", !/Patient Name/.test(triage) && !/UHID \/ Reg No/.test(triage) && !/setName\(r\.name\)/.test(triage));
const cs = rd("src/components/CaseSheetView.tsx");
t("case sheet has no name or UHID input", !/Patient Name<\/label>/.test(cs) && !/UHID \/ CR Number/.test(cs));
t("case sheet no longer takes a name from extraction", !/parsed\.patientName \|\|/.test(cs));
const dv = rd("src/components/DischargeSummaryView.tsx");
t("discharge form has no UHID input", !/UHID \/ CR Number<\/label>/.test(dv));
t("app: loaded cases pass through withoutIdentity; extraction does not set a name or UHID", /withoutIdentity\(doc\.data\(\) as ClinicalCase\)/.test(rd("src/App.tsx")) && !/extracted\.patientName \|\| existingMatch/.test(rd("src/App.tsx")));
const q = rd("src/components/QuickDischargeIntake.tsx");
t("quick discharge intake takes no name or UHID from OCR/extraction", !/ext\.patientName|ocr\.patientName/.test(q) && !/generateUHID\(\)/.test(q));

// print and copy: blank lines
const d: any = { patientName: "Rajesh Kumar", patientAge: 54, patientGender: "Male", uhid: "UHID-99", hospital: "", allergies: "", isMlc: "No" };
let text = "", html = "";
try { text = formatDischargeSummaryText(d); html = formatDischargeSummaryHtml(d); } catch (e) { text = String(e); }
t("discharge text and html print blank Name / UHID lines, never the stored values", text.includes(`PATIENT NAME:** ${IDENTITY_BLANK_LINE}`) && text.includes(`UHID / CR NUMBER:** ${IDENTITY_BLANK_LINE}`) && !/Rajesh|UHID-99/.test(text + html) && html.includes(IDENTITY_BLANK_LINE));
const pv = rd("src/components/CaseSheetPrintView.tsx");
t("case sheet print has blank Name and UHID lines", /Name:<\/span> \{IDENTITY_BLANK_LINE\}/.test(pv) && /UHID:<\/span> \{IDENTITY_BLANK_LINE\}/.test(pv));
t("discharge sheet print has blank lines", /PATIENT NAME:<\/span> \{IDENTITY_BLANK_LINE\}/.test(rd("src/components/DischargeSummaryView.tsx")));
t("case sheet text/html copy has blank lines", /\*\*Patient Name:\*\* ____/.test(cs) && /<strong>Patient Name:<\/strong> ____/.test(cs));
t("EMR copy and Word export carry no name or UHID", !/line\("Name"/.test(rd("src/utils/emrSections.ts")) && !/line\("UHID"/.test(rd("src/utils/emrSections.ts")) && !/getVal\(c\.patient\.name\)/.test(rd("src/utils/docxGenerator.ts")));
t("MLC certificate leaves the name to be written", /3\. Name, Sex & Age:<\/strong> ____/.test(rd("src/components/MlcCertificatesView.tsx")));
t("search boxes no longer invite name or UHID", !/Search by patient name|UHID/.test(rd("src/components/CasesListView.tsx").split("placeholder=")[1]?.slice(0, 80) || ""));
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);