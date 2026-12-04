import assert from "node:assert/strict";
import * as fs from "node:fs";
import { splitFragments, cleanFragment, repeatsText, hasDocumentedResult, formatAssessmentBlocks, parseAssessmentBlocks } from "./src/utils/handoverAssessment";

let n = 0;
const t = (name: string, ok: boolean) => { n++; console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) process.exitCode = 1; };

const dx = "Polytrauma — acute bilateral traumatic subdural haematomas (right convexity 8mm, left frontal 4mm); concurrent elevated Troponin I 23.5 with ECG changes in context of known CAD-TVD";
// Squashed dictation from the printed handover (bullets in one line, labels with nothing after, the diagnosis repeated)
const raw = `ASSESSMENT: ${dx} • Disability → GCS: E4 V5 M6, Pupils bilaterally equal and reactive to light , GRBS- 111 mg/dl • ECG - NORMAL SINUS RHYTHM • VBG -PH 7.37, PCO2 45 • Bedside Screening Echo:• Investigations:• CBC• CRP• LFT• RFT• TROPONIN -I• CT BRAIN WITH CT SPINE• ECG:• VBG:`;

const seen = new Set<string>();
const kept: string[] = [];
for (const f of splitFragments(raw)) {
  const c = cleanFragment(f);
  if (!c || repeatsText(c, dx)) continue;
  const k = c.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (seen.has(k)) continue; seen.add(k); kept.push(c);
}
t("the diagnosis is not repeated as a finding", !kept.some((k) => /subdural/i.test(k)));
t("empty labels (Investigations:, ECG:, VBG:, Bedside Screening Echo:) are dropped", !kept.some((k) => /^(investigations?|ecg|vbg|bedside screening echo)\s*:?$/i.test(k)));
t("bullets squashed into one line are split apart", kept.includes("CBC") && kept.includes("CRP") && kept.includes("LFT"));
const results = kept.filter(hasDocumentedResult), listed = kept.filter((k) => !hasDocumentedResult(k));
t("values go to findings (GRBS, ECG, VBG)", results.some((r) => /GRBS/.test(r)) && results.some((r) => /NORMAL SINUS/.test(r)) && results.some((r) => /7\.37/.test(r)));
t("bare test names go to 'listed, result not documented'", ["CBC", "CRP", "LFT", "RFT"].every((x) => listed.includes(x)));
t("no value is invented for a listed test", listed.every((l) => !/\d/.test(l) || /ct|troponin/i.test(l)));

const out = formatAssessmentBlocks({ diagnosis: dx, note: ["Disability → GCS: E4 V5 M6, Pupils bilaterally equal and reactive to light"], results, listed });
t("diagnosis appears exactly once in the stored text", out.split("Polytrauma").length - 1 === 1);
t("four headings, each once", ["PROVISIONAL DIAGNOSIS", "ASSESSMENT", "INVESTIGATION FINDINGS", "INVESTIGATIONS LISTED (RESULT NOT DOCUMENTED)"].every((h) => out.split("\n").filter((l) => l.trim() === h).length === 1));
const parsed = parseAssessmentBlocks(out);
t("round trip gives dx, note, results, listed in that order", parsed.map((p) => p.key).join() === "dx,note,results,listed");
t("old text without headings still displays (one plain block)", parseAssessmentBlocks("Acute MI, awaiting cath").length === 1 && parseAssessmentBlocks("Acute MI, awaiting cath")[0].key === "plain");
t("empty text gives no blocks", parseAssessmentBlocks("").length === 0);
t("no investigations => no empty headings", !formatAssessmentBlocks({ diagnosis: "AKI", note: [], results: [], listed: [] }).includes("INVESTIGATION"));
t("missing diagnosis reads 'Not yet documented' (never guessed)", /Not yet documented/.test(formatAssessmentBlocks({ diagnosis: "", note: [], results: [], listed: [] })));

const hv = fs.readFileSync("src/components/HandoverView.tsx", "utf8");
t("both handover paths use the block format", (hv.match(/\{ diagnosis: /g) || []).length >= 2);
// Card V3 (4 Dec 2026): section 4 was split into "3 · Diagnosis" and "5 · Results"; old one-box text is split on display.
t("old one-box assessment is split into the V3 sections", hv.includes("splitLegacyAssessment(row.assessment)"));
t("diagnosis text is no longer scanned as an investigation (new path)", /if \(blocks\) \{[\s\S]{0,400}splitFragments\(rawText\)/.test(hv));
console.log(`\n${n} handover assessment checks run.`);