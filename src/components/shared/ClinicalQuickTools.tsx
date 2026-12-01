// FILE: src/components/shared/ClinicalQuickTools.tsx   (NEW FILE — copy everything)
import React, { useState } from "react";
import { ShieldAlert, Syringe, Calculator, ChevronRight } from "lucide-react";
import DrugDilutionsView from "../DrugDilutionsView";

/**
 * Quick tools row list — same look and same three tools as the ER home:
 * ER Guide, Drug dilutions, Pediatric dosing. Used on the ICU and OPD home screens.
 */
interface Props {
  onOpenErGuide: () => void;
  onOpenPediatricCalculator: () => void;
  coachPrefix?: string;
}

export default function ClinicalQuickTools({ onOpenErGuide, onOpenPediatricCalculator, coachPrefix }: Props) {
  const [showDilutions, setShowDilutions] = useState(false);
  const row = "w-full flex items-center gap-3 px-3.5 py-3 text-left cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors";
  return (
    <div className="space-y-2" data-testid="clinical-quick-tools">
      <h2 className="text-[12px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider px-1 pt-1">Quick tools</h2>
      <div data-coach={coachPrefix ? `${coachPrefix}-quick-tools` : undefined}
        className="bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <button type="button" onClick={onOpenErGuide} className={row}>
          <span className="w-9 h-9 rounded-xl bg-purple-100 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5" aria-hidden="true" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[15px] font-semibold text-slate-900 dark:text-white">ER Guide</span>
            <span className="block text-[12.5px] text-slate-500 dark:text-slate-400">Protocols, drugs, RSI, sedation</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-300 dark:text-slate-600 shrink-0" aria-hidden="true" />
        </button>
        <button type="button" onClick={() => setShowDilutions(true)} className={`${row} border-t border-slate-100 dark:border-slate-800`}>
          <span className="w-9 h-9 rounded-xl bg-rose-100 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
            <Syringe className="w-5 h-5" aria-hidden="true" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[15px] font-semibold text-slate-900 dark:text-white">Drug dilutions</span>
            <span className="block text-[12.5px] text-slate-500 dark:text-slate-400">Infusion strength and pump rate, adult and paediatric</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-300 dark:text-slate-600 shrink-0" aria-hidden="true" />
        </button>
        <button type="button" onClick={onOpenPediatricCalculator} className={`${row} border-t border-slate-100 dark:border-slate-800`}>
          <span className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <Calculator className="w-5 h-5" aria-hidden="true" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[15px] font-semibold text-slate-900 dark:text-white">Pediatric Dosing</span>
            <span className="block text-[12.5px] text-slate-500 dark:text-slate-400">Weight-based drug reference</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-300 dark:text-slate-600 shrink-0" aria-hidden="true" />
        </button>
      </div>
      {showDilutions && <DrugDilutionsView onClose={() => setShowDilutions(false)} />}
    </div>
  );
}