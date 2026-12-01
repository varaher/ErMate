// FILE: src/opd/opdRxSlip.ts   (REPLACE WHOLE FILE — copy everything)
/**
 * ErMate — OPD Rx slip (print). Pure HTML builder + a print trigger that follows the booklet pattern
 * (inject a root, add a class on <html>, window.print(), clean up on afterprint).
 *
 * The slip carries NO patient name and NO UHID: blank handwritten lines only (locked 26 Nov 2026).
 * buildRxSlipHtml() refuses to build when printBlockers() is non-empty — callers cannot bypass the gate.
 */
import type { OpdVisit } from "./opdTypes";
import { allergyHits, formatFollowUpCode, printBlockers, rxLineText } from "./opdLogic";

const esc = (s: unknown) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export interface SlipDoctor { name: string | null; designation?: string | null; regNo?: string | null; hospital?: string | null }

export function buildRxSlipHtml(v: OpdVisit, doctor: SlipDoctor): { ok: true; html: string } | { ok: false; blockers: string[] } {
  const blockers = printBlockers(v);
  if (blockers.length) return { ok: false, blockers };
  const c = v.core;
  const ageSex = [v.ageYears !== null ? `${v.ageYears} y` : "Age ____", v.sex || "Sex ____"].join(" / ");
  const dx = c.diagnoses.filter((d) => d.status === "active").map((d) => `${d.text}${d.suspected ? " (suspected)" : ""}`);
  const allergies = c.allergies.status === "documented" ? c.allergies.items.join(", ")
    : c.allergies.status === "nkda" ? "No known drug allergies" : "Not documented";
  const weight = c.vitals.find((o) => /^weight$/i.test(o.name));
  const list = (items: string[]) => items.length ? `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="nd">—</p>`;
  const rxRows = v.rx.map((r, i) => {
    const hits = allergyHits(r, c.allergies);
    return `<tr><td class="n">${i + 1}</td><td>${esc(rxLineText(r, { markGaps: false }))}${hits.length ? `<div class="ov">Allergy override: ${esc(r.allergyOverride)}</div>` : ""}</td></tr>`;
  }).join("");

  const html = `
<div class="rx-slip">
  <div class="hd">
    <div><div class="h">${esc(doctor.hospital || "")}</div><div class="s">${esc(v.clinicName)}</div></div>
    <div class="r"><div>Date: ${esc(v.visitDate)}</div><div>Token: ${esc(v.token)}</div><div class="code">Patient code: <b>${esc(formatFollowUpCode(v.patientId))}</b></div></div>
  </div>
  <div class="id">
    <div>Name: <span class="blank"></span></div>
    <div>UHID: <span class="blank short"></span></div>
    <div>${esc(ageSex)}${weight ? ` · Weight ${esc(weight.value)}${weight.unit ? ` ${esc(weight.unit)}` : ""}` : ""}</div>
  </div>
  <div class="sec"><b>Allergies:</b> ${esc(allergies)}</div>
  <div class="sec"><b>Diagnosis</b>${list(dx)}</div>
  <div class="sec"><b class="rxs">℞</b>${v.rx.length ? `<table>${rxRows}</table>` : `<p class="nd">No medicines prescribed</p>`}</div>
  ${c.investigationsOrdered.length ? `<div class="sec"><b>Investigations</b>${list(c.investigationsOrdered)}</div>` : ""}
  ${c.advice.length ? `<div class="sec"><b>Advice</b>${list(c.advice)}</div>` : ""}
  ${c.redFlags.length ? `<div class="sec warn"><b>Come back immediately if</b>${list(c.redFlags)}</div>` : ""}
  ${c.referral ? `<div class="sec"><b>Referral:</b> ${esc(c.referral)}</div>` : ""}
  <div class="sec"><b>Review:</b> ${esc(c.review.text ? `${c.review.text}${c.review.date ? ` (on ${c.review.date})` : ""}` : "As advised")} </div>
  <div class="sec keep">Please keep this slip and bring it at your next visit. Patient code: <b>${esc(formatFollowUpCode(v.patientId))}</b></div>
  <div class="ft">
    <div>${esc(doctor.name || "")}${doctor.designation ? `, ${esc(doctor.designation)}` : ""}${doctor.regNo ? `<br/>Reg. No. ${esc(doctor.regNo)}` : ""}</div>
    <div class="sig">Signature</div>
  </div>
</div>`;
  return { ok: true, html };
}

export const RX_SLIP_CSS = `
#ermate-rx-print-root { display: none; }
@media print {
  @page { size: A5 portrait; margin: 10mm; }
  html.ermate-rx-print body > *:not(#ermate-rx-print-root) { display: none !important; }
  html.ermate-rx-print #ermate-rx-print-root { display: block !important; }
  .rx-slip { font: 10pt Arial, sans-serif; color: #000; }
  .rx-slip .hd { display: flex; justify-content: space-between; border-bottom: 2px solid #000; padding-bottom: 4pt; margin-bottom: 6pt; }
  .rx-slip .h { font-size: 12pt; font-weight: bold; }
  .rx-slip .r { text-align: right; font-size: 9pt; }
  .rx-slip .code b { font-size: 11pt; letter-spacing: 1px; }
  .rx-slip .id { display: grid; grid-template-columns: 1fr; gap: 4pt; margin-bottom: 6pt; }
  .rx-slip .blank { display: inline-block; border-bottom: 1px solid #000; width: 60mm; height: 10pt; }
  .rx-slip .blank.short { width: 35mm; }
  .rx-slip .sec { margin: 5pt 0; }
  .rx-slip .sec ul { margin: 2pt 0 0 14pt; padding: 0; }
  .rx-slip .rxs { font-size: 16pt; }
  .rx-slip table { width: 100%; border-collapse: collapse; margin-top: 2pt; }
  .rx-slip td { padding: 3pt 2pt; border-bottom: 1px solid #ccc; vertical-align: top; }
  .rx-slip td.n { width: 14pt; }
  .rx-slip .ov { font-size: 8pt; font-style: italic; }
  .rx-slip .warn { border: 1px solid #000; padding: 3pt; }
  .rx-slip .nd { margin: 2pt 0; color: #444; }
  .rx-slip .keep { font-size: 9pt; border-top: 1px dashed #000; padding-top: 3pt; }
  .rx-slip .ft { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 16pt; }
  .rx-slip .sig { border-top: 1px solid #000; width: 40mm; text-align: center; font-size: 8pt; }
}`;

/** Prints the slip. Returns the blockers instead when the slip may not print. */
export function printRxSlip(v: OpdVisit, doctor: SlipDoctor): string[] {
  const built = buildRxSlipHtml(v, doctor);
  if ("blockers" in built) return built.blockers;
  const ROOT = "ermate-rx-print-root";
  const STYLE = "ermate-rx-print-style";
  document.getElementById(ROOT)?.remove();
  document.getElementById(STYLE)?.remove();
  const style = document.createElement("style");
  style.id = STYLE;
  style.textContent = RX_SLIP_CSS;
  const root = document.createElement("div");
  root.id = ROOT;
  root.innerHTML = built.html; // every value escaped in buildRxSlipHtml
  document.body.appendChild(style);
  document.body.appendChild(root);
  const html = document.documentElement;
  html.classList.add("ermate-rx-print");
  const cleanup = () => {
    html.classList.remove("ermate-rx-print");
    document.getElementById(ROOT)?.remove();
    document.getElementById(STYLE)?.remove();
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  setTimeout(cleanup, 10 * 60 * 1000);
  setTimeout(() => window.print(), 150);
  return [];
}