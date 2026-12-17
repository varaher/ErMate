/**
 * Handover sheet — Word / print HTML (16 Dec 2026).
 *
 * Layout "two rows per patient" (A4 LANDSCAPE):
 *   row 1: Patient | Presenting complaints | Past history | Done | To be done | Bystander      (short fields, scan across)
 *   row 2: one full-width band: Provisional diagnosis / Initial assessment note, with its own section headings.
 * The long assessment used to sit in a 20%-wide column and ran down the whole page next to empty cells.
 *
 * Pure functions (no DOM) so the layout can be tested and rendered without the React view.
 * Nothing here removes clinical text except (a) an EMPTY "(Dx: )" label and (b) a "Vitals:" line whose every number
 * already prints in the patient cell. When in doubt the line is kept.
 */
import { isBedOnlyName } from "./handoverModel.ts";

export interface PrintRow {
  id?: string; bed?: string; name?: string; ageGender?: string; vitals?: string;
  arrivalVitals?: string; earlierVitals?: string;
  weight?: string; triage?: string;
  treatingPhysician?: string; admittingConsultant?: string; reviewingConsultant?: string;
  o2Delivery?: string; vitalsTrend?: string;
  complaints?: string; history?: string; allergies?: string;
  diagnosis?: string; differentials?: string; abcde?: string; secondaryAssessment?: string;
  devices?: string; results?: string; investigationsSent?: string; progressNotes?: string;
  disposition?: string; checks?: string; alerts?: string; reviewWarning?: string;
  assessment?: string; planDone?: string; planToBeDone?: string; bystander?: string;
}
export interface PrintMeta { date: string; from: string; to: string; time: string; }

/** A4 landscape, 12 mm side margins (px at 96 dpi). */
const CONTENT_PX = 1032;
const CHAR_PX = 5.2;
const LINE_PX = 17;
const PAD_PX = 18;
/** Printable height left for patient rows after the sheet header, the column header and the footer (A4 landscape, 10 mm margins). */
export const LANDSCAPE_ROW_BUDGET_PX = 600;
/** Column widths of row 1 (percent). */
export const ROW1_PCT = [13, 19, 17, 20, 20, 11] as const;

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** "N/AU", "Unknown", "UnknownU" … carry no age or sex: say so instead of printing noise. */
export function cleanAgeSex(v: unknown): string {
  const t = String(v ?? "").trim();
  return /\d/.test(t) ? t : "Age/sex not documented";
}

const extractObsClocks = (s: string): string[] => {
  const out: string[] = [];
  const re = /\b([01]?\d|2[0-3]):([0-5]\d)(?:\s*([AP])\.?M\.?)?\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(s || "")))) {
    let hh = parseInt(m[1], 10);
    const mm = m[2];
    const ap = (m[3] || "").toUpperCase();
    if (ap === "P" && hh < 12) hh += 12;
    if (ap === "A" && hh === 12) hh = 0;
    const normT = `${String(hh).padStart(2, "0")}:${mm}`;
    if (!out.includes(normT)) out.push(normT);
  }
  return out;
};

/** "RR 20 on 5 L O2" → normalised observation pieces: "rr 20 on 5 l o2". Labels with two spellings share one name. */
const obsPieces = (s: string): string[] =>
  String(s || "")
    .replace(/^\s*[•\-*]?\s*Vitals\s*:\s*/i, "")
    .replace(/^@\s*[0-2]?\d:[0-5]\d(?:\s*[AP]M)?\s*·?\s*/i, "")
    .split(/\s*(?:·|,|;|\||\n)\s*/)
    .map((p) => p.toLowerCase().replace(/sp\s?o2|sats?|saturation/g, "spo2").replace(/pulse|heart rate|pr\b/g, "hr")
      .replace(/resp(?:iratory)?\s*rate/g, "rr").replace(/temperature/g, "temp").replace(/[:=]/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);

/**
 * Clean the assessment text for print:
 *  - an empty "(Dx: )" / "(Dx:)" label is removed (it carries no information);
 *  - a line that starts with "Vitals:" is dropped ONLY when every observation in it (label AND value AND any support /
 *    time wording, e.g. "RR 20 on 5 L O2") AND any observation timestamp already print in the patient cell.
 *    16 Dec 2026 (HOV-R04 / HOV-R13): "@ 08:00 · HR 90" is NEVER dropped by "@ 14:00 · HR 90".
 */
export function cleanAssessmentForPrint(text: string, vitals: string): string {
  const inCell = new Set(obsPieces(String(vitals || "")));
  const cellClocks = new Set(extractObsClocks(String(vitals || "")));
  return String(text || "")
    .replace(/\r/g, "")
    .replace(/[ \t]*\(\s*Dx\s*:?\s*\)/gi, "")
    .split("\n")
    .filter((line) => {
      if (!/^\s*[•\-*]?\s*Vitals\s*:/i.test(line)) return true;
      const lineClocks = extractObsClocks(line);
      if (lineClocks.length > 0 && !lineClocks.every((t) => cellClocks.has(t))) return true;
      const pieces = obsPieces(line);
      return !(pieces.length > 0 && inCell.size > 0 && pieces.every((p) => inCell.has(p)));
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const HEADING = /^[A-Z][A-Z0-9 /&()'’,.\-]{3,}(?:\s*\([^)]*\))?:?$/;
const LABELLED = /^(PROVISIONAL DIAGNOSIS|ASSESSMENT)\s*:\s*/;

const cleanField = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * Builds the full-width assessment band text from unified PrintRow fields when present,
 * falling back cleanly to legacy `assessment` text when unified fields are not supplied.
 * Preserves every distinct clinical field without duplicating content already in `assessment`.
 */
export function buildUnifiedBandText(r: PrintRow): string {
  const cleanedAssessment = cleanAssessmentForPrint(r.assessment || "", r.vitals || "");
  const dx = cleanField(r.diagnosis);
  const diff = cleanField(r.differentials);
  const abcde = cleanField(r.abcde);
  const sec = cleanField(r.secondaryAssessment);
  const dev = cleanField(r.devices);
  const res = cleanField(r.results);
  const sent = cleanField(r.investigationsSent);
  const prog = cleanField(r.progressNotes);
  const disp = cleanField(r.disposition);
  const chk = cleanField(r.checks);

  const hasUnified = Boolean(dx || diff || abcde || sec || dev || res || sent || prog || disp || chk);
  if (!hasUnified) return cleanedAssessment;

  const sections: string[] = [];
  if (dx) {
    sections.push(`PROVISIONAL DIAGNOSIS: ${dx}`);
  }
  if (diff) {
    sections.push(`DIFFERENTIALS\n${diff}`);
  }
  if (abcde) {
    sections.push(`INITIAL ASSESSMENT\n${abcde}`);
  }
  if (sec) {
    sections.push(`SECONDARY ASSESSMENT\n${sec}`);
  }
  if (dev) {
    sections.push(`LINES / DEVICES / O2\n${dev}`);
  }
  if (res) {
    sections.push(`INVESTIGATION FINDINGS\n${res}`);
  }
  if (sent) {
    sections.push(`INVESTIGATIONS LISTED (RESULT NOT DOCUMENTED)\n${sent}`);
  }

  // Keep any non-redundant narrative ASSESSMENT or ADDENDUM block from legacy assessment text
  if (cleanedAssessment) {
    const addendumMatch = cleanedAssessment.match(/(?:^|\n)ADDENDUM\n([\s\S]*?)(?=\n[A-Z][A-Z /()-]{3,}\n|$)/);
    if (addendumMatch && addendumMatch[1].trim()) {
      sections.push(`ADDENDUM\n${addendumMatch[1].trim()}`);
    }
    const assessMatch = cleanedAssessment.match(/(?:^|\n)ASSESSMENT\n([\s\S]*?)(?=\n(?:INVESTIGATION FINDINGS|INVESTIGATIONS LISTED|INITIAL ASSESSMENT|LINES \/ DEVICES|PROGRESS NOTES|ADDENDUM|$))/);
    if (assessMatch && assessMatch[1].trim()) {
      const noteText = assessMatch[1].trim();
      const joinedSoFar = sections.join("\n").toLowerCase();
      if (!joinedSoFar.includes(noteText.toLowerCase())) {
        sections.push(`ASSESSMENT\n${noteText}`);
      }
    }
  }

  if (prog) {
    sections.push(`PROGRESS NOTES / REASSESSMENT\n${prog}`);
  }
  if (disp) {
    sections.push(`DISPOSITION\n${disp}`);
  }
  if (chk) {
    sections.push(`CHECK BEFORE ACTING\n${chk}`);
  }

  return sections.join("\n\n");
}

function buildRow1PatientSummary(r: PrintRow): { vitalsText: string; historyText: string; metaLine: string } {
  const baseVitals = r.vitals && !/not documented/i.test(String(r.vitals)) ? String(r.vitals).trim() : "";
  const o2 = cleanField(r.o2Delivery);
  const hasO2InVitals = o2 && baseVitals.toLowerCase().includes(o2.toLowerCase());
  const earlier = cleanField(r.earlierVitals);
  const trend = cleanField(r.vitalsTrend);
  const vitalsParts = [
    baseVitals,
    o2 && !hasO2InVitals ? `O2: ${o2}` : "",
    earlier ? `Earlier: ${earlier}` : "",
    trend ? `Trend:\n${trend}` : "",
  ].filter(Boolean);

  const hist = cleanField(r.history);
  const allergy = cleanField(r.allergies);
  const hasAllergyInHist = allergy && hist.toLowerCase().includes(allergy.toLowerCase());
  const historyText = [hist, allergy && !hasAllergyInHist ? `Allergy: ${allergy}` : ""].filter(Boolean).join("\n");

  const cleanDoc = (v: unknown) => {
    const s = cleanField(v);
    return s && !/^not\s+documented$/i.test(s) ? s : "";
  };
  const metaParts = [
    cleanField(r.weight) && `Wt: ${cleanField(r.weight)}`,
    cleanField(r.triage),
    cleanDoc(r.admittingConsultant) && `Admitting: ${cleanDoc(r.admittingConsultant)}`,
    cleanDoc(r.reviewingConsultant) && `Reviewing: ${cleanDoc(r.reviewingConsultant)}`,
  ].filter(Boolean);

  return { vitalsText: vitalsParts.join("\n"), historyText, metaLine: metaParts.join(" · ") };
}

/** One paragraph per line (Word ignores white-space and often drops <br/>). Warning lines red. */
export function paragraphsHtml(text: string): string {
  const t = String(text || "").replace(/\r/g, "");
  if (!t.trim()) return "";
  return t.split("\n").map((line) => {
    const safe = esc(line);
    if (!safe.trim()) return '<p style="margin:0;font-size:4pt;">&nbsp;</p>';
    return `<p style="margin:0 0 2pt 0;">${/⚠/.test(safe) ? `<span style="color:#dc2626;font-weight:bold;">${safe}</span>` : safe}</p>`;
  }).join("");
}

/** Assessment band: ALL-CAPS section titles become bold headings, "PROVISIONAL DIAGNOSIS: …" keeps its label bold. */
export function bandHtml(text: string): string {
  const t = String(text || "").replace(/\r/g, "");
  if (!t.trim()) return '<p style="margin:0;color:#6b7280;">Not documented</p>';
  return t.split("\n").map((line, i) => {
    const raw = line.trim();
    if (!raw) return '<p style="margin:0;font-size:4pt;">&nbsp;</p>';
    if (HEADING.test(raw) && /[A-Z]{3,}/.test(raw) && raw === raw.toUpperCase()) {
      return `<p style="margin:${i === 0 ? 0 : 5}pt 0 1pt 0;font-weight:bold;font-size:8pt;letter-spacing:0.5px;color:#374151;">${esc(raw)}</p>`;
    }
    const m = raw.match(LABELLED);
    const rest = m ? raw.slice(m[0].length) : "";
    // A whole narrative typed into the diagnosis field is shown as entered, and said so — never split or reworded.
    const label = m && m[1] === "PROVISIONAL DIAGNOSIS" && rest.length > 140 ? "PROVISIONAL DIAGNOSIS (long free text, as entered)" : m ? m[1] : "";
    const safe = m ? `<b>${esc(label)}:</b> ${esc(rest)}` : esc(line);
    return `<p style="margin:0 0 2pt 0;">${/⚠/.test(raw) ? `<span style="color:#dc2626;font-weight:bold;">${safe}</span>` : safe}</p>`;
  }).join("");
}

const lineCount = (text: string, charsPerLine: number) =>
  String(text || "").split(/\r?\n/).reduce((acc, l) => acc + Math.max(1, Math.ceil(l.length / Math.max(6, charsPerLine))), 0);

/** Splits the assessment into blocks (blank-line separated) and balances them over two columns, in reading order. */
export function twoColumnBlocks(text: string): [string, string] {
  const t = String(text || "").trim();
  if (!t) return ["", ""];
  const half = Math.floor((CONTENT_PX - 16) / 2 - 16) / CHAR_PX;
  const weight = (b: string) => lineCount(b, Math.floor(half)) + 1;
  let blocks = t.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  if (blocks.length === 1) {
    const lines = blocks[0].split("\n");
    if (lines.length < 14) return [t, ""];
    const mid = Math.ceil(lines.length / 2);
    return [lines.slice(0, mid).join("\n"), lines.slice(mid).join("\n")];
  }
  const total = blocks.reduce((a, b) => a + weight(b), 0);
  let best = 1, bestDiff = Infinity, left = 0;
  for (let i = 1; i < blocks.length; i++) {
    left += weight(blocks[i - 1]);
    const diff = Math.abs(left - (total - left));
    if (diff < bestDiff) { bestDiff = diff; best = i; }
  }
  if (total < 10) return [blocks.join("\n\n"), ""];
  return [blocks.slice(0, best).join("\n\n"), blocks.slice(best).join("\n\n")];
}

/** Estimated printed height of one patient (both rows). Slightly generous, so a row never silently runs off the page. */
export function estimateHybridHeight(r: PrintRow): number {
  const { vitalsText, historyText, metaLine } = buildRow1PatientSummary(r);
  const row1 = [
    [r.bed, !isBedOnlyName(r.name) ? r.name : "", cleanAgeSex(r.ageGender), metaLine, vitalsText].filter(Boolean).join("\n"),
    r.complaints || "Not documented", historyText || "Not documented", r.planDone || "—", r.planToBeDone || "—", r.bystander || "Not documented",
  ];
  let max = 1;
  row1.forEach((txt, i) => {
    const usable = (ROW1_PCT[i] / 100) * CONTENT_PX - 16;
    max = Math.max(max, lineCount(txt, Math.floor(usable / CHAR_PX)));
  });
  const [bl, br] = twoColumnBlocks(buildUnifiedBandText(r));
  const halfChars = Math.floor(((CONTENT_PX - 16) / 2 - 16) / CHAR_PX);
  const band = Math.max(lineCount(bl, halfChars), lineCount(br, halfChars));
  return Math.ceil(max * LINE_PX + PAD_PX + band * LINE_PX + PAD_PX + 16 + (r.reviewWarning ? LINE_PX * 2 : 0));
}

/** Packs patients onto sheets by estimated height. A patient taller than a sheet gets its own sheet and flows over. Order never changes. */
export function paginateHybrid<T extends PrintRow>(rows: T[], budget = LANDSCAPE_ROW_BUDGET_PX): T[][] {
  const pages: T[][] = [];
  let cur: T[] = [];
  let used = 0;
  for (const r of rows) {
    const h = estimateHybridHeight(r);
    if (cur.length && used + h > budget) { pages.push(cur); cur = []; used = 0; }
    cur.push(r);
    used += h;
    if (h > budget) { pages.push(cur); cur = []; used = 0; }
  }
  if (cur.length) pages.push(cur);
  return pages.length ? pages : [[]];
}

/** The assessment band in one or two columns (a nested table: Word and browsers both keep it side by side). */
export function bandColumnsHtml(text: string): string {
  const [l, r] = twoColumnBlocks(text);
  if (!r) return bandHtml(l);
  return `<table style="width:100%;border-collapse:collapse;border:none;table-layout:fixed;"><tr>`
    + `<td style="width:50%;border:none;padding:0 8px 0 0;vertical-align:top;font-size:8.5pt;">${bandHtml(l)}</td>`
    + `<td style="width:50%;border:none;border-left:1px dotted #9ca3af;padding:0 0 0 8px;vertical-align:top;font-size:8.5pt;">${bandHtml(r)}</td>`
    + `</tr></table>`;
}

const TH = "border:1px solid #000000;padding:6px 8px;font-weight:bold;text-align:left;background-color:#f3f4f6;font-size:8.5pt;color:#000000;";
const TD = "border:1px solid #000000;padding:6px 8px;vertical-align:top;font-size:8.5pt;color:#1f2937;line-height:1.5;";

const cell = (text: string, empty: string) => {
  const html = paragraphsHtml(text);
  return html || `<p style="margin:0;color:#6b7280;">${empty}</p>`;
};

/** Both table rows of one patient. */
export function patientRowsHtml(r: PrintRow): string {
  const { vitalsText, historyText, metaLine } = buildRow1PatientSummary(r);
  const vitals = vitalsText
    ? `<div style="font-family:monospace;font-size:7.5pt;color:#374151;margin-top:4px;">${esc(vitalsText).replace(/\n/g, "<br/>")}</div>` : "";
  const metaHtml = metaLine
    ? `<div style="font-family:monospace;font-size:7pt;color:#4b5563;margin-top:2px;">${esc(metaLine)}</div>` : "";
  const name = r.name && !isBedOnlyName(r.name) ? `<div style="font-weight:bold;color:#4f46e5;font-size:9pt;margin-top:3px;">${esc(r.name)}</div>` : "";
  const bandText = buildUnifiedBandText(r);
  return `
            <tr style="page-break-inside:avoid;">
              <td style="${TD}background-color:#fafafa;width:${ROW1_PCT[0]}%;">
                <div style="font-weight:bold;font-family:monospace;font-size:9pt;color:#111827;">${esc(r.bed || "Bed not set")}</div>
                ${name}
                <div style="font-family:monospace;font-size:8pt;color:#4b5563;margin-top:2px;">${esc(cleanAgeSex(r.ageGender))}</div>
                ${metaHtml}
                ${vitals}
              </td>
              <td style="${TD}width:${ROW1_PCT[1]}%;">${cell(r.complaints || "", "Not documented")}</td>
              <td style="${TD}width:${ROW1_PCT[2]}%;">${cell(historyText || "", "Not documented")}</td>
              <td style="${TD}width:${ROW1_PCT[3]}%;">${cell(r.planDone || "", "—")}</td>
              <td style="${TD}width:${ROW1_PCT[4]}%;">${cell(r.planToBeDone || "", "—")}</td>
              <td style="${TD}width:${ROW1_PCT[5]}%;">${cell(r.bystander || "", "Not documented")}</td>
            </tr>
            <tr>
              <td colspan="6" style="${TD}background-color:#fcfcfd;border-top:1px dashed #6b7280;">
                <div style="font-size:7.5pt;font-weight:bold;text-transform:uppercase;letter-spacing:1px;color:#4f46e5;margin-bottom:3px;">Provisional diagnosis / Initial assessment note &mdash; ${esc(r.bed || "Bed not set")}</div>
                ${r.reviewWarning ? paragraphsHtml(r.reviewWarning) : ""}
                ${bandColumnsHtml(bandText)}
              </td>
            </tr>`;
}

/** The complete Word body: one block per sheet, each with its header, the column header and the footer. */
export function buildHandoverWordBody(pages: PrintRow[][], hospitalName: string, meta: PrintMeta): string {
  const total = Math.max(1, pages.length);
  let html = "";
  pages.forEach((chunk, pageIdx) => {
    html += `
        <div style="page-break-after:always;font-family:Arial,sans-serif;">
          <table style="width:100%;border-collapse:collapse;border:none;margin-bottom:8px;">
            <tr style="border:none;">
              <td style="border:none;padding:0;width:60%;text-align:left;vertical-align:middle;">
                <span style="font-family:Arial,sans-serif;font-size:11.5pt;font-weight:bold;color:#111827;">${esc(hospitalName.toUpperCase())} | EMERGENCY DEPARTMENT</span>
                <div style="font-family:Arial,sans-serif;font-size:8pt;color:#6b7280;font-weight:bold;text-transform:uppercase;letter-spacing:1px;margin-top:3px;">DOCTORS' HANDOVER SHEET &mdash; SHEET ${pageIdx + 1} OF ${total}</div>
              </td>
              <td style="border:none;padding:0;width:40%;text-align:right;vertical-align:middle;font-family:Arial,sans-serif;font-size:8.5pt;color:#374151;line-height:1.4;">
                <strong>DATE:</strong> ${esc(meta.date)} &nbsp;|&nbsp; <strong>FROM:</strong> ${esc(meta.from)} &nbsp;|&nbsp; <strong>TO:</strong> ${esc(meta.to)}<br/>
                <strong>SHIFT TIME:</strong> ${esc(meta.time)}
              </td>
            </tr>
          </table>
          <table style="width:100%;border-collapse:collapse;border:1.5px solid #000000;font-family:Arial,sans-serif;font-size:8.5pt;table-layout:fixed;">
            <thead>
              <tr style="background-color:#f3f4f6;">
                <th style="${TH}width:${ROW1_PCT[0]}%;">Patient</th>
                <th style="${TH}width:${ROW1_PCT[1]}%;">Presenting complaints</th>
                <th style="${TH}width:${ROW1_PCT[2]}%;">Past medical history</th>
                <th style="${TH}width:${ROW1_PCT[3]}%;">Done (ECG, VBG, Echo, Investigations)</th>
                <th style="${TH}width:${ROW1_PCT[4]}%;">To be done / Pending</th>
                <th style="${TH}width:${ROW1_PCT[5]}%;">Bystander update / given time</th>
              </tr>
            </thead>
            <tbody>${chunk.map(patientRowsHtml).join("")}
            </tbody>
          </table>
          <div style="font-family:Arial,sans-serif;font-size:7.5pt;color:#6b7280;text-align:center;margin-top:8px;">
            CONFIDENTIAL CLINICAL HANDOVER TRANSITION DOCUMENT &bull; Verify all medication doses, pending reports and current patient status at bedside before assuming care.
          </div>
        </div>`;
  });
  return html;
}

/** The whole .doc file: A4 LANDSCAPE for Word and for the browser. */
export function buildHandoverWordDocument(pages: PrintRow[][], hospitalName: string, meta: PrintMeta): string {
  return `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="utf-8">
<title>Doctors Handover Sheet</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>90</w:Zoom><w:DoNotOptimizeForBrowser/></w:WordDocument></xml><![endif]-->
<style>
  @page { size: A4 landscape; margin: 10mm 12mm; }
  @page WordSection1 { size: 841.9pt 595.3pt; mso-page-orientation: landscape; margin: 10mm 12mm; }
  div.WordSection1 { page: WordSection1; }
  body { font-family: Arial, sans-serif; }
</style>
</head>
<body>
<div class="WordSection1">
${buildHandoverWordBody(pages, hospitalName, meta)}
</div>
</body>
</html>`;
}