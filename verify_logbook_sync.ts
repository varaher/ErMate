import fs from "fs";
import { buildLogbookEntryFromCase, shouldSyncCaseToUserLogbook } from "./src/utils/logbookSync";

let passed = 0;
let failed = 0;

function assert(description: string, condition: boolean) {
  if (condition) {
    console.log(`✓ PASS: ${description}`);
    passed++;
  } else {
    console.error(`✗ FAIL: ${description}`);
    failed++;
  }
}

console.log("--- TEST SUITE: Logbook Synchronization & Security Verification ---");

// 1. Blueprint schema verification
const blueprint = JSON.parse(fs.readFileSync("./firebase-blueprint.json", "utf-8"));
assert("Blueprint defines LogbookEntry entity", !!blueprint.entities?.LogbookEntry);
assert("Blueprint defines /users/{userId}/logbook/{entryId} path", !!blueprint.firestore?.["/users/{userId}/logbook/{entryId}"]);
assert("Blueprint path references LogbookEntry", blueprint.firestore?.["/users/{userId}/logbook/{entryId}"]?.schema === "LogbookEntry");

// 2. firestore.rules verification
const rules = fs.readFileSync("./firestore.rules", "utf-8");
assert("firestore.rules contains logbook subcollection match", rules.includes("match /logbook/{entryId}"));
assert("firestore.rules allows create for logged in owner", rules.includes("allow create: if isLoggedIn() && isOwner(userId)"));
assert("firestore.rules allows update for logged in owner", rules.includes("allow update: if isLoggedIn() && isOwner(userId)"));
assert("firestore.rules allows read, delete for logged in owner", rules.includes("allow read, delete: if isLoggedIn() && isOwner(userId)"));
assert("firestore.rules enforces isValidId on entryId", rules.includes("isValidId(entryId)"));
assert("firestore.rules enforces ownerUid matching userId", rules.includes("d.get('ownerUid', '') == userId") && rules.includes("logbookEntryLinked(incoming())"));

// 3. Logbook V2 mapping (pure; no AI)
import { LOGBOOK_SCHEMA, hasLogbookConfirmation, logbookTriageLabel, csvCell, safeClinicalLabel } from "./src/utils/logbookModel";
const mockAdultCase: any = {
  id: "case-123",
  patient: { name: "John Doe", uhid: "UH99887766", age: 45, gender: "male", caseType: "Medical", triageLevel: 2, dateOpened: "2026-10-20" },
  proceduresChecked: ["IV Cannulation", "12-Lead ECG", "Some Rare Thing"],
  otherProcedures: "Wound irrigation; mystery manoeuvre",
  provisionalPrimaryDiagnosis: "Acute coronary syndrome",
  dispositionDetails: { dispositionType: "Admit" },
  createdAt: "2026-10-20T10:00:00.000Z",
  workspaceType: "hospital", hospitalId: "hosp-alpha", hospitalName: "Metro Emergency Hospital",
  createdByUid: "doc-uid-1", createdByRole: "Resident",
  logbookConfirmedBy: { "doc-uid-1": true },
};
const e = buildLogbookEntryFromCase(mockAdultCase, "doc-uid-1");
assert("Entry has composite entryId, owner and source", e.entryId === "doc-uid-1_case-123" && e.ownerUid === "doc-uid-1" && e.sourceCaseId === "case-123");
assert("Schema version 2", e.schemaVersion === LOGBOOK_SCHEMA && LOGBOOK_SCHEMA === 2);
assert("Adult classified", e.ageGroup === "adult");
assert("Triage level kept (five-level)", e.triageLevel === 2);
assert("Procedures are NEVER inferred as personally performed", Array.isArray(e.proceduresPerformed) && e.proceduresPerformed.length === 0);
assert("Recognised procedures become exposure events, participation unconfirmed", (e.procedureEvents || []).some(p => p.name === "IV cannulation") && (e.procedureEvents || []).some(p => p.name === "12-lead ECG") && Object.keys(e.procedureParticipation || {}).length === 0);
assert("Unrecognised procedure text is flagged, not copied", e.otherProceduresNeedReview === true && !JSON.stringify(e).includes("mystery") && !JSON.stringify(e).includes("Rare Thing"));
assert("Known name inside 'other procedures' is usable", (e.procedureEvents || []).some(p => p.name === "Wound irrigation"));
assert("Provisional diagnosis kept; final blank until finalized", e.provisionalDiagnosis === "Acute coronary syndrome" && e.finalDiagnosis === null);
assert("Final diagnosis only from a FINALIZED discharge summary", buildLogbookEntryFromCase({ ...mockAdultCase, dischargeInfo: { summaryStatus: "DRAFT", primaryDiagnosis: "X" } }, "doc-uid-1").finalDiagnosis === null && buildLogbookEntryFromCase({ ...mockAdultCase, dischargeInfo: { summaryStatus: "FINALIZED", primaryDiagnosis: "NSTEMI" } }, "doc-uid-1").finalDiagnosis === "NSTEMI");
assert("Disposition only from the allowed list", e.disposition === "Admit" && buildLogbookEntryFromCase({ ...mockAdultCase, dispositionDetails: { dispositionType: "free text here" } }, "doc-uid-1").disposition === null);
assert("Hospital and date history kept", e.hospitalNameAtTime === "Metro Emergency Hospital" && e.dateSeen === "2026-10-20");
assert("No patient name or UHID anywhere in the entry", !JSON.stringify(e).includes("John Doe") && !JSON.stringify(e).includes("UH99887766"));
assert("Identifiers in a diagnosis are redacted", !String(safeClinicalLabel("Chest pain John Doe UHID: UH99887766", { patient: { name: "John Doe" } })).includes("John Doe") && !String(safeClinicalLabel("Chest pain John Doe UHID: UH99887766", { patient: { name: "John Doe" } })).includes("UH99887766"));
assert("A narrative is never copied", safeClinicalLabel("x".repeat(300), {}) === null && safeClinicalLabel("line one\nline two", {}) === null);
assert("Undocumented age/gender/triage stay unknown", (() => { const u = buildLogbookEntryFromCase({ id: "u1", patient: {}, workspaceType: "hospital", createdByUid: "a" }, "a"); return u.ageGroup === "unknown" && u.gender === undefined && u.triageLevel === null && u.dateSeen === "unknown" && u.caseCategory === "Not documented"; })());
const peds = buildLogbookEntryFromCase({ id: "p1", patient: { age: "6 months", gender: "female" }, workspaceType: "hospital", createdByUid: "a" }, "a");
assert("6 months classified pediatric", peds.ageGroup === "pediatric");
const legacyTri = buildLogbookEntryFromCase({ id: "t1", patient: { triageCategory: "P1 (Red)" }, workspaceType: "hospital", createdByUid: "a" }, "a");
assert("Legacy P1/P2/P3 triage preserved", /^P1/.test(legacyTri.triageCategory || "") && /legacy/.test(logbookTriageLabel(legacyTri)));
// Personal annotations survive a source refresh
const old: any = { ...e, schemaVersion: 2, clinicalRole: "Primary clinician", clinicalSystem: "Cardiovascular", learningPoints: "Check ECG early", skills: ["ECG"], supervisorLabel: "Dr A", procedureParticipation: { "check:iv_cannulation": { participation: "Performed", supervision: "Directly supervised" } }, hospitalNameAtTime: "Original Hospital", dateSeen: "2026-09-01", createdAt: "2026-09-01T00:00:00.000Z" };
const re = buildLogbookEntryFromCase({ ...mockAdultCase, hospitalName: "Changed Hospital", dateOpened: "2026-12-01" }, "doc-uid-1", old);
assert("Refresh keeps personal role, learning, skills, participation", re.clinicalRole === "Primary clinician" && re.learningPoints === "Check ECG early" && re.skills?.[0] === "ECG" && re.procedureParticipation?.["check:iv_cannulation"]?.participation === "Performed");
assert("Refresh keeps original hospital, date and createdAt", re.hospitalNameAtTime === "Original Hospital" && re.dateSeen === "2026-09-01" && re.createdAt === "2026-09-01T00:00:00.000Z");
// CSV formula injection
assert("CSV cell neutralises formulas", csvCell("=SUM(A1)").startsWith("\"'=") && csvCell('a"b') === '"a""b"');

// 4. Activation rules
assert("Confirmed marker for this clinician activates", hasLogbookConfirmation(mockAdultCase, "doc-uid-1"));
assert("Another clinician's marker does not activate me", !hasLogbookConfirmation(mockAdultCase, "doc-uid-2"));
assert("No marker (draft / triage-only / autosave) does not activate", !hasLogbookConfirmation({ ...mockAdultCase, logbookConfirmedBy: undefined }, "doc-uid-1"));
assert("Individual case needs ownership too", !hasLogbookConfirmation({ workspaceType: "individual", ownerUid: "someone-else", logbookConfirmedBy: { "doc-uid-1": true } }, "doc-uid-1") && hasLogbookConfirmation({ workspaceType: "individual", ownerUid: "doc-uid-1", logbookConfirmedBy: { "doc-uid-1": true } }, "doc-uid-1"));
assert("Legacy case with only a doctorEmail never activates", !shouldSyncCaseToUserLogbook({ id: "case-x", doctorEmail: "doc@domain.com" }, "doc-other", "doc@domain.com"));
assert("Trial cases never sync", !shouldSyncCaseToUserLogbook({ id: "trial-1", workspaceType: "hospital", createdByUid: "a" }, "a"));

// 6. Server route graceful error handling check
const logbookRouteCode = fs.readFileSync("./server/routes/logbook.routes.ts", "utf-8");
assert("server logbook route handles permission error gracefully", logbookRouteCode.includes("isPermissionOrAuthError"));
assert("server logbook route returns client_sync_fallback status", logbookRouteCode.includes("client_sync_fallback"));
assert("server logbook route does not output fatal error for missing Admin credentials", !logbookRouteCode.includes('console.error("Logbook sync error:", error)'));

// 7. App.tsx direct sync wiring check
const appCode = fs.readFileSync("./src/App.tsx", "utf-8");
assert("App.tsx imports syncCaseToLogbookDirect", appCode.includes("syncCaseToLogbookDirect"));
assert("App.tsx calls syncCaseToLogbookDirect in case save handler", appCode.includes("syncCaseToLogbookDirect(caseToSave"));
assert("App.tsx syncs only for an explicit (logbookCommit) save, never autosave", /options\?\.logbookCommit && !isAutosave && auth\.currentUser\) \{\s*void syncCaseToLogbookDirect\(caseToSave/.test(appCode));
assert("App.tsx writes the marker for the saving clinician only", /logbookConfirmedBy: \{ \.\.\.\(\(previousCase as any\)\?\.logbookConfirmedBy \|\| \{\}\), \[editUid\]: true/.test(appCode));
const cvCode = fs.readFileSync("./src/components/CaseSheetView.tsx", "utf-8");
assert("Case sheet explicit save passes logbookCommit", cvCode.includes("{ logbookCommit: true }"));
assert("Autosave never passes logbookCommit", !/autosave: true[^\n]*logbookCommit/.test(cvCode));
assert("firestore.rules: a clinician can only mark a case for their own uid", rules.includes("function logbookMarkersOwnOnly()") && /allow create: if isLoggedIn\(\) && logbookMarkersOwnOnly\(\)/.test(rules) && /allow update: if isLoggedIn\(\) && logbookMarkersOwnOnly\(\)/.test(rules));
assert("App.tsx calls syncCaseToLogbookDirect in review handler", appCode.includes("syncCaseToLogbookDirect(finalSavedCase"));

const psv = fs.readFileSync("./src/components/ProfileSettingsView.tsx", "utf-8");
const ul = fs.readFileSync("./src/components/UniversalLogbook.tsx", "utf-8");
assert("Log Book section mounts the V2 screen", /selectedSubSection === "log-book"\) \{\s*title = "My Logbook";\s*content = <UniversalLogbook/.test(psv));
assert("V2 screen has a default export and the four tabs", /export default function UniversalLogbook/.test(ul) && ["overview","cases","procedures","reports"].every(k => ul.includes(`tabBtn("${k}"`)));
assert("Exports and print stay behind the Pro guard", (ul.match(/guardPro\("logbook-export"\)/g) || []).length === 2);
assert("Earlier (pre-V2) records are listed, not dropped", ul.includes("Earlier records") && ul.includes("unsynced"));
assert("Personal edits use a transaction with a stale-edit check", ul.includes("runTransaction") && ul.includes("changed on another device"));
assert("Screen never claims supervisor verification or accreditation", /not supervisor sign-off/.test(ul) && !/accredited by|verified by supervisor/i.test(ul.replace(/not an accredited portfolio/,"")));

// 8. Re-audit fixes (LOG-11..18)
import { reconcileParticipation, findIdentifierRisk } from "./src/utils/logbookModel";
assert("LOG-11 rules: entry id must be uid_sourceCase and fields allow-listed", rules.includes("function logbookEntryLinked(d)") && rules.includes("entryId == userId + '_' + d.get('sourceCaseId', '')") && rules.includes("function logbookFieldsAllowed(d)"));
assert("LOG-11 rules: create needs this clinician's marker on the source case", /allow create: if isLoggedIn\(\) && isOwner\(userId\)\s*&& isValidId\(entryId\)\s*&& logbookEntryLinked\(incoming\(\)\)\s*&& get\(\/databases\/\$\(database\)\/documents\/cases\/\$\(incoming\(\)\.sourceCaseId\)\)\.data\s*\.get\('logbookConfirmedBy', \{\}\)\.get\(userId, false\) == true/.test(rules));
assert("LOG-11 rules: update cannot re-point the source case", rules.includes("incoming().get('sourceCaseId', '') == existing().get('sourceCaseId'"));
assert("LOG-12 discharge persistence refreshes the Logbook entry", /checkConsentOnCaseSaved\(\);\s*\/\/ A finalized summary[\s\S]{0,200}syncCaseToLogbookDirect\(\{ id: updated\.id \}, editUid\)/.test(appCode));
assert("LOG-13 trial conversion writes the marker and syncs", /logbookConfirmedBy: \{ \.\.\.\(\(currentTrial as any\)\.logbookConfirmedBy \|\| \{\}\), \[user\.uid\]: true/.test(appCode) && appCode.includes("syncCaseToLogbookDirect({ id: realCaseId }, user.uid, user.email)"));
assert("LOG-14 earlier records are labelled as not-yet-in-logbook", ul.includes("Not yet in your logbook") && ul.includes("Neither is counted in the statistics"));
// LOG-15 reconciliation: checklist participation moves to a later procedure note of the same name; separate procedures are not merged
const prev: any = { "check:endotracheal_intubation": { participation: "Performed", supervision: "Directly supervised" } };
const rec1 = reconcileParticipation([{ id: "note:n1", name: "Endotracheal intubation", source: "note", date: null }], prev);
assert("LOG-15 participation survives checklist -> note", rec1["note:n1"]?.participation === "Performed");
const rec2 = reconcileParticipation([{ id: "note:n1", name: "Endotracheal intubation", source: "note", date: null }, { id: "note:n2", name: "Endotracheal intubation", source: "note", date: null }], prev);
assert("LOG-15 two separate procedures of one name are not merged", !rec2["note:n1"] && !rec2["note:n2"]);
assert("LOG-15 UI keeps participation and supervision consistent", ul.includes("const allowedSupervision") && ul.includes("if(!allowedSupervision(part).includes(sup)) sup=\"Not documented\""));
assert("LOG-17 identifier check: email, MRN, phone, name flagged; clinical learning text passes", !!findIdentifierRisk("mail a@b.com") && !!findIdentifierRisk("UHID 1234") && !!findIdentifierRisk("call 9876543210") && !!findIdentifierRisk("Mr Kumar had") && findIdentifierRisk("Check ECG within 10 minutes of arrival") === null && findIdentifierRisk("Seen on 12/10/2026, BP 90/60") === null);
assert("LOG-17 notes with identifiers are not saved and are withheld from exports", ul.includes("Not saved: your notes appear to contain") && ul.includes("safeNote(e.learningPoints)") && !ul.includes("They contain no patient names"));
assert("LOG-18 reconnect clears the retry memory", /const online=\(\)=>\{tried\.current\.clear\(\);refresh\(\);\}/.test(ul));
assert("Filters collapse behind a button", ul.includes("aria-expanded={showFilters}"));
assert("Blueprint carries the V2 fields", !!blueprint.entities?.LogbookEntry?.properties?.procedureEvents && !!blueprint.entities?.LogbookEntry?.properties?.schemaVersion);

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
} else {
  console.log("All logbook synchronization and security tests passed!");
}