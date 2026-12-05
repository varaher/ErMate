/**
 * "Events leading up" (SAMPLE history, the E): what the patient was doing right before the illness or injury started,
 * including any trigger or mechanism of injury. One definition, shared by every extraction prompt and by the checks that
 * decide whether a returned event is kept.
 *
 * It is NOT the symptoms, NOT how long they have lasted, NOT "presented to the ED", and NOT part of the HPI (the HPI is
 * the story of the illness itself). Only what the doctor actually said is kept; nothing is inferred.
 */

/** Prompt text for the `events` field. Same wording everywhere. */
export const EVENTS_FIELD_RULE = `events (Events leading up to the illness or injury):
  What the patient was doing, or what happened, RIGHT BEFORE the illness or injury started: the activity, the
  circumstance, a trigger, or the mechanism of injury. Only if the doctor said it.
  Keep the doctor's own words, short. Examples (the doctor said it, so it is kept):
    "was climbing stairs when the chest pain started"
    "was waiting at the airport when the breathlessness started"
    "woke from sleep with chest pain"
    "after having outside food"
    "after missing dialysis"
    "two-wheeler hit by a car"; "fell from a ladder"; "snake bite while working in the field"
    "found lying unconscious at home"
  Applies to medical cases as well as trauma: any stated activity, circumstance or trigger just before onset.
  NOT events: symptoms, how long the symptoms have lasted ("fever for 3 days"), "presented to the ED", examination
  findings, vitals, treatment, investigations.
  Do not repeat the events text inside "hpi". The HPI tells the course of the illness; the pre-onset activity, trigger
  or mechanism lives only in "events".
  If the doctor explicitly says there was NO preceding trauma, injury or event ("no history of trauma", "denies fall"),
  write that denial as said ("No history of trauma"). Do not turn it into an injury.
  An old event is NOT the cause of today's illness: "RTA five years ago, now fever" has no events ("").
  If the doctor did not say what the patient was doing before the illness began, return "" (never guess, never write
  filler such as "acute symptom onset prior to arrival").`;

const PLACEHOLDERS = new Set(["unknown", "not specified", "not documented", "n/a", "na", "none", "nil", "no", "no event", "no trauma", "-", "--"]);

// Words that start a symptom, not an event.
const SYMPTOM_LED = /^(?:fever|cough|cold|vomiting|loose stools?|diarrhoea|diarrhea|illness|febrile|symptoms?)\b/i;
const BOILERPLATE = /\b(?:acute symptom onset|presented to (?:the )?(?:ed|er|emergency|hospital)|evaluation of fever|history of fever|urgent evaluation)\b/i;
// Vitals / examination dump markers (events must never be a survey or exam copied in).
const EXAM_OR_VITALS = /\b(?:bp|hr|rr|spo2|gcs|pupils?|airway|bowel sounds?|air entry|s1 s2|guarding|rigidity|tender(?:ness)?)\b|\b\d{2,3}\s*\/\s*\d{2,3}\b|\bmm\s?hg\b/i;

// Trauma, poisoning, bite and similar triggers (the original list, unchanged).
const TRIGGER = /\b(rta\b|road traffic accident|motor vehicle|accident|fall|fell|trauma|assault|hit\s+by|injury|injuries|fracture|burn|drowning|bite|sting|poison|ingestion|ingested|consumption|consumed|organophosphate|pesticide|kerosene|overdose|collapse[ds]?|collapsing|exertional|exertion|syncope|unconscious|found\s+(?:lying|collapsed|unconscious)|electrocution|struck|wound|post-op|surgery)\b/i;

// "while / when / after / during ..." plus a concrete activity or circumstance.
const ONSET_CONNECTIVE = /\b(?:while|when|after|during|following|upon|on waking|woke|waking|before|at the time of|soon after|immediately after)\b/i;
const ACTIVITY_WORD = /\b(?:meals?|food|lunch|dinner|breakfast|sleep|asleep|travel|journey|flight|airport|dialysis|medicine|medication|tablets?|injection|exercise|work|walk|walking|stairs|bath|toilet|urination|defecation|prayer|wedding|party|alcohol|drinking|smoking|exposure|rest|resting|sitting|standing|lying|driving|riding|playing|running|lifting|eating|sleeping|waiting|working|climbing|cooking|shouting|argument|stress|missed|missing|skipped|stopped|started|new)\b/i;
// -ing words that are symptoms or filler, not activities.
const NOT_ACTIVITY_ING = /\b(?:vomiting|bleeding|coughing|worsening|increasing|decreasing|progressing|persisting|continuing|burning|morning|evening|during|nothing|something|anything|everything|being|having|following|according|including|regarding|presenting|complaining|swelling|itching|sweating|shivering)\b/gi;

function hasActivityVerb(t: string): boolean {
  const stripped = t.replace(NOT_ACTIVITY_ING, " ");
  return /\b[a-z]{3,}ing\b/i.test(stripped);
}

// An old event (years ago, "old", "previous") is history, not what led up to today's illness.
const HISTORICAL = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|several|few)\s+(?:years?|yrs?)\s+(?:ago|back|earlier|prior)\b|\b(?:old|previous|previously|past|prior|remote)\s+(?:rta|accident|fall|trauma|injury|fracture|surgery|burn|poisoning)\b|\b(?:in|during)\s+(?:19|20)\d{2}\b|\bchildhood\b/i;
export function isHistoricalMention(text: unknown): boolean {
  return typeof text === "string" && HISTORICAL.test(text);
}

// The doctor said there was NO preceding trauma / injury / event. A documented negative, kept as said.
const DENIAL = /^\s*(?:no|nil|denies|denied|without)\s+(?:any\s+|known\s+|reported\s+|h\/o\s+|history\s+of\s+|preceding\s+|precipitating\s+|recent\s+)*(?:trauma|injury|injuries|fall|falls|accident|rta|event|events|poisoning|ingestion|bite|sting|exertion)\b/i;
export function isExplicitDenial(text: unknown): boolean {
  return typeof text === "string" && text.trim().length <= 120 && DENIAL.test(text) && !/\b(?:but|however|except)\b/i.test(text);
}

/** True when the text is a stated pre-onset event: a trigger or mechanism, or an activity/circumstance just before onset. */
export function isDocumentedPrecedingEvent(text: unknown): boolean {
  if (typeof text !== "string") return false;
  const t = text.trim();
  if (!t || t.length > 300) return false;
  if (t.split(/\s+/).length > 45) return false; // a whole narrative is not an event
  if (isHistoricalMention(t)) return false;
  if (PLACEHOLDERS.has(t.toLowerCase().replace(/[.\s]+$/g, ""))) return false;
  if (SYMPTOM_LED.test(t)) return false;
  if (BOILERPLATE.test(t)) return false;
  if (EXAM_OR_VITALS.test(t)) return false;
  if (TRIGGER.test(t)) return true;
  if (ONSET_CONNECTIVE.test(t) && (ACTIVITY_WORD.test(t) || hasActivityVerb(t))) return true;
  // A short bare activity phrase ("Climbing stairs", "Took insulin and did not have breakfast"): opens with an activity verb.
  if (t.split(/\s+/).length <= 14 && /^(?:was\s+|had\s+been\s+)?(?:[a-z]{3,}ing|took|had|ate|drank|missed|skipped|stopped|started|did\s+not|didn.t)\b/i.test(t) && (ACTIVITY_WORD.test(t) || hasActivityVerb(t))) return true;
  return false;
}

/** An event, or an explicit denial of one. This is what the Events field may hold. */
export function isPrecedingEventOrDenial(text: unknown): boolean {
  return isDocumentedPrecedingEvent(text) || isExplicitDenial(text);
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Takes the events text back out of an HPI that repeated it (sentence by sentence). The events stay in their own field.
 * If that would leave the HPI empty, the HPI is returned unchanged: never blank a doctor's HPI.
 */
export function stripEventsFromHpi(hpi: unknown, events: unknown): string {
  const h = typeof hpi === "string" ? hpi.trim() : "";
  const e = typeof events === "string" ? events.trim() : "";
  if (!h || !e) return h;
  const ne = norm(e);
  if (ne.length < 12) return h;
  const sentences = h.split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((s) => {
    const ns = norm(s);
    if (!ns) return false;
    if (ns === ne) return false;
    if (ns.length >= 12 && ne.includes(ns)) return false;
    if (ne.length >= 12 && ns.includes(ne) && ns.length <= ne.length + 25) return false;
    return true;
  });
  const out = kept.join(" ").trim();
  return out || h;
}