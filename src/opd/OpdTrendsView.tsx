// FILE: src/opd/OpdTrendsView.tsx   (copy everything below this line — new file or replace whole file)
import React, { useMemo, useState } from "react";
import { ArrowLeft, TrendingUp } from "lucide-react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { OpdVisit } from "./opdTypes";
import { trendSeriesFor } from "./opdSpecialty";
import { buildOpdTrends, filterOpdWindow, type OpdTrendWindow } from "./opdTrends";

interface Props { current: OpdVisit; visits: OpdVisit[]; onClose: () => void }

const WINDOWS: { id: OpdTrendWindow; label: string }[] = [
  { id: "last3", label: "Last 3 visits" }, { id: "6m", label: "6 months" }, { id: "all", label: "All" },
];

/** One point per visit. Gaps stay gaps (connectNulls off) — nothing is interpolated. */
export default function OpdTrendsView({ current, visits, onClose }: Props) {
  const [win, setWin] = useState<OpdTrendWindow>("all");
  const series = useMemo(() => filterOpdWindow(buildOpdTrends(visits, trendSeriesFor(current.specialty)), win), [visits, current.specialty, win]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-50 dark:bg-slate-950 overflow-y-auto" role="dialog" aria-modal="true" aria-label="OPD trends">
      <div className="max-w-3xl mx-auto px-4 pt-3 pb-24 space-y-3">
        <button type="button" onClick={onClose} className="min-h-[44px] flex items-center gap-1 text-sm font-medium text-purple-700 dark:text-purple-300">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back to visit
        </button>
        <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <TrendingUp className="w-5 h-5 text-purple-600" aria-hidden="true" /> Trends · {visits.length} {visits.length === 1 ? "visit" : "visits"}
        </h2>
        <div className="flex bg-slate-100 dark:bg-slate-900 rounded-xl p-0.5">
          {WINDOWS.map((w) => (
            <button key={w.id} type="button" onClick={() => setWin(w.id)}
              className={`flex-1 min-h-[36px] rounded-lg text-xs font-semibold ${win === w.id ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm" : "text-slate-600 dark:text-slate-400"}`}>
              {w.label}
            </button>
          ))}
        </div>
        {series.length === 0 && <p className="text-sm text-slate-600 dark:text-slate-400">No values recorded yet for this patient's trend measurements.</p>}
        {series.map((s) => {
          const data = s.points.map((p) => ({ date: p.date.slice(5), value: p.value, draft: p.draft }));
          const latest = [...s.points].reverse().find((p) => p.value !== null);
          return (
            <div key={s.key} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3">
              <div className="flex items-baseline justify-between">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">{s.label}{s.unit ? ` (${s.unit})` : " (unit not stated)"}</p>
                {latest && <p className="text-xs text-slate-600 dark:text-slate-400">Latest {latest.value} · {latest.date}{latest.draft ? " · draft" : ""}</p>}
              </div>
              <div className="h-40 mt-2">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: -18 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="date" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} domain={["auto", "auto"]} />
                    <Tooltip />
                    <Line type="monotone" dataKey="value" stroke="#7c3aed" strokeWidth={2} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}