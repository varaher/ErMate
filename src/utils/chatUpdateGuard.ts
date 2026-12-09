// Guards the one-tap "Apply" suggestions from Discuss chat (9 Dec 2026).
// The model may suggest changing a record; only these fields, with these types, are ever allowed through.
// Used on the server (so a junk suggestion never reaches the screen) and again on the client before the write.
// No imports on purpose: the Node server loads this file directly.

type Kind = "str" | "strArr" | "strOrStrArr" | "obj";
const MAX_STR = 4000;
const MAX_ITEMS = 30;
const MAX_ITEM = 500;

const ALLOWED: Record<string, Record<string, Kind | Record<string, "str">>> = {
  case: {
    provisionalPrimaryDiagnosis: "str",
    progressNotes: "str",
    investigationResultsSummary: "str",
    secondaryAssessment: "str",
  },
  handover: {
    toBeDone: "strArr",
    done: "strArr",
    diagnosis: "str",
    alertRow: "str",
    story: "str",
    pmh: "str",
    presentingComplaint: "str",
    vitalsNow: "str",
  },
  discharge: {
    followUpAdvice: "str",
    hospitalCourse: "str",
    investigationSummary: "str",
    diagnosisAtDischarge: "strOrStrArr",
  },
  mortality_audit: {
    clinicalSummary: "str",
    resuscitationDetails: "str",
    causeOfDeath: { immediate: "str", antecedent: "str", underlying: "str", contributing: "str" },
  },
};

const cleanStr = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim().length > 0 ? v.trim().slice(0, max) : null;

const cleanArr = (v: unknown): string[] | null => {
  if (!Array.isArray(v)) return null;
  const out = v.map((x) => cleanStr(x, MAX_ITEM)).filter((x): x is string => !!x).slice(0, MAX_ITEMS);
  return out.length ? out : null;
};

/** Returns only the allowed, correctly typed fields for this record type; null if nothing is left. */
export function sanitizeChatUpdate(contextType: string, update: unknown): Record<string, any> | null {
  const spec = ALLOWED[contextType];
  if (!spec || !update || typeof update !== "object" || Array.isArray(update)) return null;
  const out: Record<string, any> = {};
  for (const key of Object.keys(spec)) {
    if (!Object.prototype.hasOwnProperty.call(update, key)) continue;
    const raw = (update as any)[key];
    const rule = spec[key];
    if (rule === "str") {
      const s = cleanStr(raw, MAX_STR); if (s) out[key] = s;
    } else if (rule === "strArr") {
      const a = cleanArr(raw); if (a) out[key] = a;
    } else if (rule === "strOrStrArr") {
      const s = cleanStr(raw, MAX_STR); const a = cleanArr(raw);
      if (s) out[key] = s; else if (a) out[key] = a;
    } else if (typeof rule === "object") {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const sub: Record<string, string> = {};
      for (const k of Object.keys(rule)) {
        const s = cleanStr((raw as any)[k], MAX_STR); if (s) sub[k] = s;
      }
      if (Object.keys(sub).length) out[key] = sub;
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Finds `[UPDATE: {...}]` in a model reply. Uses brace matching (strings respected), so arrays and
 * values containing "]" parse correctly. The tag is always removed from the visible text.
 */
export function extractUpdateTag(text: string): { clean: string; update: Record<string, any> | null } {
  const start = text.search(/\[UPDATE:\s*\{/);
  if (start < 0) return { clean: text, update: null };
  const open = text.indexOf("{", start);
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) { end = i; break; } }
  }
  if (end < 0) return { clean: text, update: null };
  let close = end + 1;
  while (close < text.length && /\s/.test(text[close])) close++;
  if (text[close] !== "]") return { clean: text, update: null };
  let update: Record<string, any> | null = null;
  try {
    const parsed = JSON.parse(text.slice(open, end + 1));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) update = parsed;
  } catch { /* leave null */ }
  const clean = (text.slice(0, start) + text.slice(close + 1)).replace(/\n{3,}/g, "\n\n").trim();
  return { clean, update };
}