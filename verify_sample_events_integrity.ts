import * as fs from "node:fs";
import { isDocumentedPrecedingEvent, stripEventsFromHpi, EVENTS_FIELD_RULE, isExplicitDenial, isHistoricalMention, isPrecedingEventOrDenial } from "./server/precedingEvent.ts";
import { deriveExplicitEvents, isExplicitPrecipitatingEvent, composeHpiFromRecorded } from "./server/scribeChatTurn.ts";
import { refineEventsText } from "./server/extraction.ts";
import { resolveHpi, resolveDraftHpi } from "./src/utils/historyFields";

let n = 0;
const t = (name: string, ok: boolean) => { n++; console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) process.exitCode = 1; };

// 1. What the patient was doing right before onset is KEPT (these were all dropped before: no trauma keyword)
for (const e of [
  "Was waiting at the airport when the shortness of breath started",
  "Chest pain started while climbing stairs",
  "Woke from sleep with chest pain",
  "Developed vomiting after having outside food",
  "Breathlessness after missing dialysis",
  "Sudden chest pain while resting at home",
  "Giddiness after standing up from the toilet",
]) t(`kept: ${e}`, isDocumentedPrecedingEvent(e));

// 2. Trauma, mechanism, poisoning etc. still kept
for (const e of ["Two-wheeler hit by a car", "Fell from a ladder at work", "Snake bite while working in the field", "Found lying unconscious at home", "Alleged consumption of organophosphate at home"])
  t(`kept (trauma/mechanism): ${e}`, isDocumentedPrecedingEvent(e));

// 3. Not events: symptoms, durations, boilerplate, exam or vitals dumps, placeholders
for (const e of [
  "Fever for 3 days", "Fever started yesterday evening, worsened today", "Cough and cold since 2 days", "Acute symptom onset prior to arrival",
  "Patient presented to ED for urgent evaluation", "Airway patent. Bilateral air entry clear. S1 S2 heard. GCS 15. Pupils equal.",
  "Per abdomen soft, non-tender. Bowel sounds present. No guarding. No rigidity.", "BP 140/80, HR 110", "Not documented", "Unknown", "", "Abdominal pain with vomiting and increasing weakness",
]) t(`rejected: ${e || "(empty)"}`, !isDocumentedPrecedingEvent(e));

// 4. The live voice-scribe path now keeps it (it used to require a trauma word)
const live = deriveExplicitEvents({ events: "Was waiting at the airport when the shortness of breath started" });
t("scribe path keeps an activity event", live === "Was waiting at the airport when the shortness of breath started");
t("scribe path still rejects an exam dump", deriveExplicitEvents({ events: "Airway patent. GCS 15. Pupils equal." }, "Airway patent. GCS 15. Pupils equal.") === null);
t("old validator name still works and agrees", isExplicitPrecipitatingEvent("Chest pain started while climbing stairs") && !isExplicitPrecipitatingEvent("Fever for 3 days"));

// 5. Extraction post-processing: kept, or blank. Never invented wording around it
t("refine keeps a stated activity event", refineEventsText("After missing dialysis", "", "Breathlessness", "") === "After missing dialysis");
t("refine drops a symptom returned as an event", refineEventsText("Fever for 3 days", "", "Fever", "Fever for 3 days") === "");
t("refine: nothing dictated -> blank (no 'Acute ... prior to ER arrival')", refineEventsText(null, "Patient has white cell count 12", "", "White cell count is 12") === "");
t("refine: 'white' is not 'hit' (whole words only)", !/hite/i.test(refineEventsText(null, "white blood cells raised", "", "")));
t("refine: stated fall kept in the doctor's words, nothing added", refineEventsText(null, "Alleged fall from stairs at home", "", "") === "Fall from stairs at home");
t("refine: explicit 'no trauma' is recorded as a denial, not an injury", refineEventsText(null, "No history of trauma or fall. Fever 2 days", "", "") === "No history of trauma or fall");

// 6. Events are NOT mixed into the HPI
t("HPI repeating the event: the event sentence is taken out", stripEventsFromHpi("Was waiting at the airport when the shortness of breath started. Progressive for 2 hours, no relief with rest.", "Was waiting at the airport when the shortness of breath started") === "Progressive for 2 hours, no relief with rest.");
t("HPI that is only the event is left alone (never blank an HPI)", stripEventsFromHpi("Fell from a ladder", "Fell from a ladder") === "Fell from a ladder");
t("HPI without the event is unchanged", stripEventsFromHpi("Fever for 3 days with cough", "Fell from a ladder") === "Fever for 3 days with cough");
t("fallback HPI = symptoms only", composeHpiFromRecorded({ symptoms: "Chest pain 1 hour", events: "while climbing stairs" }) === "Chest pain 1 hour");
t("discharge/draft HPI fallback = symptoms only", resolveHpi({ symptoms: "Chest pain", events: "Fall" }) === "Chest pain" && resolveDraftHpi({ symptoms: "Chest pain", events: "Fall" }) === "Chest pain");
t("a typed HPI is never replaced", resolveDraftHpi({ existingHpi: "Typed by doctor", symptoms: "x", events: "y" }) === "Typed by doctor");

// 7. One definition in every prompt; the old trauma-only wording is gone
const vx = fs.readFileSync("server/voiceExtraction.ts", "utf8");
const ex = fs.readFileSync("server/extraction.ts", "utf8");
const sv = fs.readFileSync("server.ts", "utf8");
t("voice and case extraction prompts use the shared events rule", vx.includes("${EVENTS_FIELD_RULE}") && ex.includes("${EVENTS_FIELD_RULE}"));
t("the voice prompt no longer forces blank for every non-trauma case", !/events MUST BE "" \(empty string\) or null/.test(vx));
t("server.ts dictation prompt describes the activity/trigger, not trauma only", /right before the illness or injury started/.test(sv));
t("shared rule says: not symptoms, not duration, not in HPI, never guess", /NOT events: symptoms/.test(EVENTS_FIELD_RULE) && /Do not repeat the events text inside "hpi"/.test(EVENTS_FIELD_RULE) && /never guess/.test(EVENTS_FIELD_RULE));
t("voice HPI spec tells the model to keep the event out of the HPI", /goes in "events" only/.test(vx));
t("discharge HPI no longer takes the events text", !/historyOfPresentIllness: existingDischarge\.historyOfPresentIllness \|\| caseToSync\.sampleHistory\?\.events/.test(fs.readFileSync("src/components/CaseSheetView.tsx", "utf8")));

// 8. Dictation table (model output simulated; every deterministic layer after the model is real)
// [dictation, what the model returned for events, expected stored E]
const rows: [string, string, string][] = [
  ["52 male chest pain for 1 hour, started while climbing stairs, known diabetic", "Climbing stairs", "Climbing stairs"],
  ["30 female syncope while passing urine, no seizure", "While passing urine", "While passing urine"],
  ["25 male facial swelling and breathlessness after eating prawns, known shellfish allergy", "After eating prawns", "After eating prawns"],
  ["40 male snake bite on right foot while working in the field, swelling since 1 hour", "Snake bite while working in the field", "Snake bite while working in the field"],
  ["28 male two wheeler hit by a car, head injury, GCS 13", "Two-wheeler hit by a car", "Two-wheeler hit by a car"],
  ["3 year old child seizure while asleep, no fever", "Seizure while asleep", "Seizure while asleep"],
  ["60 male diabetic, giddiness and sweating, took insulin and did not have breakfast", "Took insulin and did not have breakfast", "Took insulin and did not have breakfast"],
  ["45 male fever for 3 days with chills", "Fever for 3 days", ""],
  ["50 male chest pain since morning", "Chest pain since morning", ""],
  ["38 male fever 2 days, old RTA five years ago", "Old RTA five years ago", ""],
  ["35 male abdominal pain, no history of trauma", "No history of trauma", "No history of trauma"],
  ["35 male abdominal pain, denies fall", "", "Denies fall"],
];
for (const [dict, modelEv, want] of rows) {
  const viaRefine = refineEventsText(modelEv, dict, "", dict);
  t(`dictation -> E "${want || "(blank)"}" :: ${dict.slice(0, 45)}`, viaRefine === want);
}
// Symptom overlap no longer kills a valid event
t("event is kept even when it overlaps the symptom text", refineEventsText("Chest pain while climbing stairs", "", "Chest pain while climbing stairs", "") === "Chest pain while climbing stairs");
// Scribe path
t("scribe: denial kept", deriveExplicitEvents({ events: "No history of trauma" }, "abdominal pain, no history of trauma") === "No history of trauma");
t("scribe: old RTA in dictation is not today's event", deriveExplicitEvents({}, "fever 2 days, old RTA five years ago") === null);
t("scribe: old RTA returned by the model is rejected", deriveExplicitEvents({ events: "Old RTA five years ago" }, "fever 2 days") === null);
t("scribe: vitals-only update yields no event (existing one is kept by the merge)", deriveExplicitEvents({ vitals: { hr: 90 } }, "BP 120/80 HR 90") === null);
// Validators
t("denial is recognised", isExplicitDenial("No history of trauma") && isExplicitDenial("Denies fall") && !isExplicitDenial("No fever but fell from stairs"));
t("historical mention is recognised", isHistoricalMention("RTA five years ago") && isHistoricalMention("old fracture") && !isHistoricalMention("Fell from a ladder at work"));
t("a whole narrative is not an event", !isDocumentedPrecedingEvent("Patient was at home yesterday evening when he noticed some discomfort in the chest which gradually increased over the next few hours and then spread to the left arm with sweating and he came to hospital with his family by car"));
t("denial counts as an allowed value", isPrecedingEventOrDenial("Denies fall"));
// Merge (src/App.tsx): the recorded E wins; a vitals-only update cannot blank it
const app = fs.readFileSync("src/App.tsx", "utf8");
t("App merge keeps the recorded event first", /events: existingMatch\?\.sampleHistory\.events \|\| extracted\.sampleHistory\?\.events/.test(app));
// Sources of E that are not the doctor's words
const cv = fs.readFileSync("src/components/CaseSheetView.tsx", "utf8");
t("OCR scan summary is never written to Events", !/events: parsed\.extractedSummary/.test(cv));
const qs = fs.readFileSync("src/mate/quicksheetcase.ts", "utf8");
t("MATE quick sheet maps an Events line", /events: p\.events/.test(qs));
import { parsePastedSheetSections } from "./src/mate/pastedsheetsections";
const ps = parsePastedSheetSections("Presenting Complaints:\n- Chest pain\nEvents leading up:\nWhile climbing stairs\nHistory of Present Illness:\nChest pain for 1 hour");
t("pasted sheet: Events line read separately from HPI", ps.events === "While climbing stairs" && ps.hpi === "Chest pain for 1 hour");
t("pasted sheet: no Events line -> none", parsePastedSheetSections("Presenting Complaints:\n- Fever\nHistory of Present Illness:\nFever 3 days").events === undefined);
console.log(`\n${n} sample-events integrity checks run.`);