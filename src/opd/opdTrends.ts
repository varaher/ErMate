// FILE: src/opd/opdTrends.ts   (copy everything below this line — new file or replace whole file)
/**
 * OPD Trends — pure helpers. One point per visit per measurement, plotted at the visit date.
 * Rule 8: only values dictated/typed into a visit are used. A visit without the value is a gap — never
 * interpolated. Values with two numbers ("7.7 → 8.7") are skipped, not guessed. Units are not converted:
 * a series whose readings carry different units is split by unit.
 */
import type { OpdObservation, OpdVisit } from "./opdTypes";
import { parseBp, parseSingleNumber } from "../icu/icuTrends";

export type OpdTrendWindow = "last3" | "6m" | "all";

export interface OpdTrendPoint { visitId: string; date: string; value: number | null; draft: boolean }
export interface OpdTrendSeries { key: string; label: string; unit: string | null; points: OpdTrendPoint[] }

const ALIASES: Record<string, RegExp> = {
  BP: /^(bp|blood pressure)$/i,
  Weight: /^(weight|wt)$/i,
  RBS: /^(rbs|grbs|random blood sugar|random sugar)$/i,
  FBS: /^(fbs|fasting blood sugar|fasting sugar)$/i,
  PPBS: /^(ppbs|post ?prandial( blood)? sugar)$/i,
  HbA1c: /^(hba1c|a1c|glycated haemoglobin|glycated hemoglobin)$/i,
  Creatinine: /^(creatinine|s\.? ?creatinine|serum creatinine|cr)$/i,
  TSH: /^tsh$/i,
  HR: /^(hr|pr|pulse|heart rate)$/i,
  INR: /^inr$/i,
  Hb: /^(hb|haemoglobin|hemoglobin)$/i,
  Potassium: /^(k|potassium|s\.? ?potassium)$/i,
  eGFR: /^egfr$/i,
};

function matches(name: string, key: string): boolean {
  const re = ALIASES[key];
  return re ? re.test(name.trim()) : name.trim().toLowerCase() === key.toLowerCase();
}

/** Visits oldest → newest. Includes drafts (marked) so the doctor sees today's value before signing. */
export function buildOpdTrends(visits: OpdVisit[], keys: string[]): OpdTrendSeries[] {
  const ordered = [...visits].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const out: OpdTrendSeries[] = [];
  for (const key of keys) {
    if (key === "BP") {
      const sys: OpdTrendPoint[] = [];
      const dia: OpdTrendPoint[] = [];
      for (const v of ordered) {
        const o = v.core.vitals.find((x) => matches(x.name, "BP"));
        const bp = o ? parseBp(o.value) : null;
        sys.push({ visitId: v.id, date: v.visitDate, value: bp ? bp.sys : null, draft: v.status !== "signed" });
        dia.push({ visitId: v.id, date: v.visitDate, value: bp ? bp.dia : null, draft: v.status !== "signed" });
      }
      if (sys.some((p) => p.value !== null)) {
        out.push({ key: "BP_SYS", label: "Systolic BP", unit: "mmHg", points: sys });
        out.push({ key: "BP_DIA", label: "Diastolic BP", unit: "mmHg", points: dia });
      }
      continue;
    }
    // one reading per visit (the last one said), grouped by unit as dictated
    const readings = ordered.map((v) => {
      const all: OpdObservation[] = [...v.core.vitals, ...v.core.reports].filter((x) => matches(x.name, key));
      const o = all[all.length - 1];
      return { v, unit: o ? (o.unit || "").trim() : null, value: o ? parseSingleNumber(o.value) : null };
    });
    const units = Array.from(new Set(readings.filter((r) => r.unit !== null && r.value !== null).map((r) => r.unit as string)));
    for (const unit of units) {
      const pts = readings.map((r) => ({
        visitId: r.v.id, date: r.v.visitDate, value: r.unit === unit ? r.value : null, draft: r.v.status !== "signed",
      }));
      out.push({ key: unit ? `${key}_${unit}` : key, label: key, unit: unit || null, points: pts });
    }
  }
  return out;
}

export function filterOpdWindow(series: OpdTrendSeries[], w: OpdTrendWindow, today = new Date()): OpdTrendSeries[] {
  if (w === "all") return series;
  return series.map((s) => {
    let pts = s.points;
    if (w === "last3") pts = pts.slice(-3);
    else {
      const cut = new Date(today);
      cut.setMonth(cut.getMonth() - 6);
      const key = `${cut.getFullYear()}-${String(cut.getMonth() + 1).padStart(2, "0")}-${String(cut.getDate()).padStart(2, "0")}`;
      pts = pts.filter((p) => p.date >= key);
    }
    return { ...s, points: pts };
  }).filter((s) => s.points.some((p) => p.value !== null));
}