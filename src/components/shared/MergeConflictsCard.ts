/**
 * Edits that conflicted with a version saved on another device (Residual R6, 1 Dec 2026). Both values are
 * kept on the record until the doctor picks one; signing is refused until every card is resolved.
 *
 * Written with React.createElement (no JSX) so this file works with a .ts extension.
 */
import React from "react";
import { ShieldAlert } from "lucide-react";
import { describeConflicts, type MergeConflictRecord } from "../../utils/docMerge";

const h = React.createElement;

function show(json: string): string {
  let v: unknown;
  try { v = JSON.parse(json); } catch { return json; }
  if (v === null || v === undefined || v === "") return "(removed / empty)";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map((x) => (typeof x === "object" ? show(JSON.stringify(x)) : String(x))).join("; ") || "(empty list)";
  if (typeof v === "object") {
    return Object.entries(v as Record<string, unknown>)
      .filter(([k, x]) => k !== "id" && x !== null && x !== "" && x !== false && typeof x !== "object")
      .map(([k, x]) => `${k}: ${x}`).join(", ") || "(details)";
  }
  return String(v);
}

export default function MergeConflictsCard({ records, readOnly, onResolve }: {
  records: MergeConflictRecord[];
  readOnly?: boolean;
  onResolve: (recordId: string, keep: "mine" | "theirs") => void;
}) {
  if (!records.length) return null;
  return h("div", {
    className: "rounded-2xl border-2 border-rose-400 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/30 p-3 space-y-2",
    role: "alert", "data-testid": "merge-conflicts",
  },
    h("p", { className: "text-sm font-bold text-rose-900 dark:text-rose-100 flex items-center gap-1.5" },
      h(ShieldAlert, { className: "w-4 h-4", "aria-hidden": true }),
      ` Changed on two devices — choose what to keep (${records.length})`),
    h("p", { className: "text-xs text-rose-900 dark:text-rose-200" },
      "Both versions are kept until you choose. The record cannot be signed until then."),
    ...records.map((r) =>
      h("div", { key: r.id, className: "rounded-xl bg-white/80 dark:bg-slate-900/60 border border-rose-200 dark:border-rose-800 p-2 space-y-1.5" },
        h("p", { className: "text-xs font-semibold text-rose-900 dark:text-rose-100 capitalize" }, describeConflicts([r.path])),
        h("div", { className: "grid sm:grid-cols-2 gap-2 text-xs text-slate-800 dark:text-slate-200" },
          h("div", null,
            h("p", { className: "font-semibold text-slate-600 dark:text-slate-400" }, "This device"),
            h("p", { className: "whitespace-pre-wrap" }, show(r.mineJson))),
          h("div", null,
            h("p", { className: "font-semibold text-slate-600 dark:text-slate-400" }, "Other device (saved)"),
            h("p", { className: "whitespace-pre-wrap" }, show(r.theirsJson)))),
        readOnly ? null : h("div", { className: "flex gap-2" },
          h("button", { type: "button", onClick: () => onResolve(r.id, "mine"), className: "min-h-[40px] flex-1 rounded-xl bg-rose-600 text-white text-xs font-semibold" }, "Keep this device's"),
          h("button", { type: "button", onClick: () => onResolve(r.id, "theirs"), className: "min-h-[40px] flex-1 rounded-xl border border-rose-300 text-rose-800 dark:text-rose-200 text-xs font-semibold" }, "Keep other device's")))),
  );
}