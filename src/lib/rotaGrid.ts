/**
 * Universal grid rota reader (4 Dec 2026). NEW FILE. Pure — tested in verify_rota_grid.ts.
 *
 * Most hospitals keep the rota as a GRID: names down the side, dates across the top, a short form in each cell
 * (G1, M, A, N1, 12HR, O, L, CL …). Every hospital has its own short forms, so ErMate never guesses them:
 *  - each shift in the team's shift timings lists the short forms used for it ("M", "MOR"),
 *  - the off-duty slot lists the "not a duty" forms (O, OFF, L, CL, CO …),
 *  - anything else found in the rota is shown as "unknown" and the admin says once what it means
 *    (saved for next month).
 * Excel / CSV are read here directly (exact, no AI). A photo or PDF is first transcribed to the same table.
 * Times are India time (IST, +05:30).
 */

export interface GridSlot { id: string; name: string; start?: string; end?: string; offDuty?: boolean; codes?: string[] }
export interface GridMember { email: string; name: string }
export interface GridCell { name: string; date: string; code: string; row: number; col: number }
export interface ParsedGrid { dates: string[]; names: string[]; cells: GridCell[]; dateRow: number; nameCol: number }
export interface GridShift { doctorEmail: string; doctorName: string; shiftType: string; startIso: string; endIso: string; code: string; date: string }
export interface GridResult {
  shifts: GridShift[];
  unknownCodes: { code: string; count: number; example: string }[];
  unmatchedNames: { name: string; cells: number }[];
  offCells: number;
  emptyCells: number;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, "0");
const validYmd = (y: number, m: number, d: number) => {
  if (!(y > 1990 && y < 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return "";
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : "";
};
const fullYear = (y: number) => (y < 100 ? 2000 + y : y);

/** Month / year hint from a tab name or title: "DEC 26", "nov 26 (2)", "December 2026", "2026-12". */
export function monthHint(text: string): { year?: number; month?: number } {
  const s = String(text || "").toLowerCase();
  const m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s*[-' ]?\s*(\d{2,4})?\b/.exec(s);
  if (m) return { month: MONTHS[m[1]], year: m[2] ? fullYear(Number(m[2])) : undefined };
  const iso = /\b(20\d{2})[-/](\d{1,2})\b/.exec(s);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]) };
  return {};
}

/** A header cell → YYYY-MM-DD, or "". India order (day first) for numeric dates. */
export function parseDateCell(raw: string, hint: { year?: number; month?: number }): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  // an Excel date kept as a plain number (the cell had no date format)
  if (/^\d{5}(?:\.0+)?$/.test(s) && +s > 40000 && +s < 60000) {
    const d = new Date(Math.round((Math.floor(+s) - 25569) * 86400000));
    return validYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[\s\-/.]*(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?(?:[\s\-/.,]*(\d{2,4}))?$/i.exec(s);
  if (m) return validYmd(m[3] ? fullYear(+m[3]) : hint.year || new Date().getFullYear(), MONTHS[m[2].toLowerCase()], +m[1]);
  m = /^(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?[\s\-/.]*(\d{1,2})(?:[\s\-/.,]*(\d{2,4}))?$/i.exec(s);
  if (m) return validYmd(m[3] ? fullYear(+m[3]) : hint.year || new Date().getFullYear(), MONTHS[m[1].toLowerCase()], +m[2]);
  m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})$/.exec(s);
  if (m) return validYmd(fullYear(+m[3]), +m[2], +m[1]);
  m = /^(\d{1,2})[/.\-](\d{1,2})$/.exec(s);
  if (m) return validYmd(hint.year || new Date().getFullYear(), +m[2], +m[1]);
  // a bare day number ("1", "01", "1st") needs the month from the tab / title
  m = /^(\d{1,2})(?:st|nd|rd|th)?$/i.exec(s);
  if (m && hint.month) return validYmd(hint.year || new Date().getFullYear(), hint.month, +m[1]);
  // "Mon 1", "1 Mon"
  m = /^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?\s+(\d{1,2})$|^(\d{1,2})\s+(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*$/i.exec(s);
  if (m && hint.month) return validYmd(hint.year || new Date().getFullYear(), hint.month, +(m[1] || m[2]));
  return "";
}

const looksLikeName = (s: string) => /[a-z]{2,}/i.test(s) && !/^(name|names|doctor|doctors|staff|date|day|total|sl\.?\s*no|s\.?\s*no)$/i.test(s.trim());

/**
 * Finds the grid: the row with the most date cells (≥ 5) is the header; the name column is the column
 * left of the first date with the most name-like cells below it. Returns null when it is not a grid.
 */
export function parseGrid(rows: string[][], hintText = ""): ParsedGrid | null {
  const hint = monthHint(hintText);
  let best = { row: -1, count: 0, cols: [] as { col: number; date: string }[] };
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const cols = (rows[r] || []).map((c, col) => ({ col, date: parseDateCell(c, hint) })).filter((x) => x.date);
    if (cols.length > best.count) best = { row: r, count: cols.length, cols };
  }
  // no month in the header itself (bare 1..31)? try again with the month from the title rows
  if (best.count < 5 && !hint.month) {
    const titleHint = monthHint(rows.slice(0, 4).map((r) => r.join(" ")).join(" "));
    if (titleHint.month) return parseGrid(rows, `${hintText} ${["", "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"][titleHint.month]} ${titleHint.year || ""}`);
  }
  if (best.count < 5) return null;
  const firstDateCol = Math.min(...best.cols.map((c) => c.col));
  let nameCol = -1, nameScore = 0;
  for (let c = 0; c < firstDateCol; c++) {
    let score = 0;
    for (let r = best.row + 1; r < rows.length; r++) if (looksLikeName(String(rows[r]?.[c] || ""))) score++;
    if (score > nameScore) { nameScore = score; nameCol = c; }
  }
  if (nameCol < 0) return null;
  const cells: GridCell[] = [];
  const names: string[] = [];
  for (let r = best.row + 1; r < rows.length; r++) {
    const name = String(rows[r]?.[nameCol] || "").replace(/\s+/g, " ").trim();
    if (!looksLikeName(name)) continue;
    // a second header row further down (another group) is skipped, not read as a person
    if ((rows[r] || []).filter((c) => parseDateCell(c, hint)).length >= 5) continue;
    names.push(name);
    for (const { col, date } of best.cols) {
      cells.push({ name, date, code: String(rows[r]?.[col] || "").trim(), row: r, col });
    }
  }
  return { dates: best.cols.map((c) => c.date), names, cells, dateRow: best.row, nameCol };
}

/** "N1" "n 1" "12 HR" → "N1" "N1" "12HR". A cell may hold two: "M/N1", "M + A". */
export const normCode = (c: string) => String(c || "").toUpperCase().replace(/[\s.]/g, "");
export function splitCell(c: string): string[] {
  return String(c || "").split(/[/,+&]|\s{2,}/).map(normCode).filter(Boolean);
}

/** code → slot id ("" for not-a-duty). Shift slots' own short forms first, then the team's saved meanings. */
export function codeTable(slots: GridSlot[], saved: Record<string, string> = {}): Map<string, string> {
  const t = new Map<string, string>();
  for (const s of slots) {
    for (const c of s.codes || []) { const k = normCode(c); if (k) t.set(k, s.offDuty ? "" : s.id); }
  }
  for (const [c, v] of Object.entries(saved)) { const k = normCode(c); if (k && !t.has(k)) t.set(k, v === "off" ? "" : v); }
  return t;
}

export const nameKey = (s: string) => String(s || "").toLowerCase().replace(/^(dr|sr|sis|mr|ms|mrs)\.?\s+/i, "").replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();

/** Rota name → team member email. Saved aliases first; then exact; then unique first-name / prefix match. */
export function matchMember(name: string, members: GridMember[], aliases: Record<string, string> = {}): string {
  const k = nameKey(name);
  if (!k) return "";
  const alias = aliases[k];
  if (alias !== undefined) return alias; // "" = marked "not in team"
  const keyed = members.map((m) => ({ m, k: nameKey(m.name), e: m.email.toLowerCase().split("@")[0].replace(/[^a-z]/g, "") }));
  const exact = keyed.filter((x) => x.k === k);
  if (exact.length === 1) return exact[0].m.email.toLowerCase();
  const tokens = k.split(" ");
  const first = tokens[0];
  // "PRINCE P" ↔ "Prince Paul": first name equal and every later initial matches a later word
  const fits = keyed.filter((x) => {
    const mt = x.k.split(" ");
    if (mt[0] !== first) return false;
    return tokens.slice(1).every((t) => mt.slice(1).some((w) => w.startsWith(t)));
  });
  if (fits.length === 1) return fits[0].m.email.toLowerCase();
  if (tokens.length === 1) {
    const byEmail = keyed.filter((x) => x.e && (x.e === first || x.e.startsWith(first)));
    if (byEmail.length === 1 && fits.length === 0) return byEmail[0].m.email.toLowerCase();
  }
  return "";
}

const istIso = (date: string, hhmm: string) => new Date(Date.parse(`${date}T${hhmm}:00+05:30`)).toISOString();
const addDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

/** Cells → duties, using the team's short forms. Nothing is guessed: unknown codes and names are reported. */
export function gridToShifts(grid: ParsedGrid, slots: GridSlot[], members: GridMember[], saved: { codes?: Record<string, string>; aliases?: Record<string, string> } = {}): GridResult {
  const table = codeTable(slots, saved.codes || {});
  const byId = new Map(slots.map((s) => [s.id, s]));
  const unknown = new Map<string, { count: number; example: string }>();
  const unmatched = new Map<string, number>();
  const shifts: GridShift[] = [];
  let offCells = 0, emptyCells = 0;
  const emailOf = new Map<string, string>();
  const notInTeam = new Set<string>();
  for (const n of grid.names) {
    emailOf.set(n, matchMember(n, members, saved.aliases || {}));
    if ((saved.aliases || {})[nameKey(n)] === "") notInTeam.add(n); // admin said: not in the ErMate team
  }
  const memberName = new Map(members.map((m) => [m.email.toLowerCase(), m.name]));
  for (const cell of grid.cells) {
    const codes = splitCell(cell.code);
    if (!codes.length) { emptyCells++; continue; }
    for (const code of codes) {
      if (!table.has(code)) {
        const u = unknown.get(code) || { count: 0, example: `${cell.name}, ${cell.date}` };
        u.count++; unknown.set(code, u);
        continue;
      }
      const slotId = table.get(code)!;
      if (!slotId) { offCells++; continue; }
      const slot = byId.get(slotId);
      if (!slot || !slot.start || !slot.end) { const u = unknown.get(code) || { count: 0, example: `${cell.name}, ${cell.date}` }; u.count++; unknown.set(code, u); continue; }
      const email = emailOf.get(cell.name) || "";
      if (!email) { if (!notInTeam.has(cell.name)) unmatched.set(cell.name, (unmatched.get(cell.name) || 0) + 1); continue; }
      const overnight = slot.end <= slot.start;
      shifts.push({
        doctorEmail: email, doctorName: memberName.get(email) || cell.name, shiftType: slot.name || code,
        startIso: istIso(cell.date, slot.start), endIso: istIso(overnight ? addDay(cell.date) : cell.date, slot.end),
        code, date: cell.date,
      });
    }
  }
  return {
    shifts,
    unknownCodes: [...unknown.entries()].map(([code, v]) => ({ code, ...v })).sort((a, b) => b.count - a.count),
    unmatchedNames: [...unmatched.entries()].map(([name, cells]) => ({ name, cells })),
    offCells, emptyCells,
  };
}

/** Short forms → text for the editor ("M, MOR") and back. */
export const codesToText = (codes?: string[]) => (codes || []).join(", ");
export const textToCodes = (t: string) => [...new Set(String(t || "").split(/[,;]+/).map(normCode).filter(Boolean))].slice(0, 12);

/** Same short form on two shifts = ambiguous: block saving. */
export function duplicateCodes(slots: GridSlot[]): string[] {
  const seen = new Map<string, number>(), dup = new Set<string>();
  for (const s of slots) for (const c of s.codes || []) { const k = normCode(c); if (!k) continue; if (seen.has(k)) dup.add(k); seen.set(k, 1); }
  return [...dup];
}