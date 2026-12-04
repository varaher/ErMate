/**
 * verify_rota_grid.ts — EXECUTED tests for universal grid rota reading (4 Dec 2026).
 *   npx tsx verify_rota_grid.ts
 * A made-up rota shaped like real hospital rotas (names × dates × short forms, two staff groups, off/leave
 * codes, an unknown code, an unmatched name). No real staff.
 */
import { readFileSync } from "fs";
import { parseGrid, gridToShifts, parseDateCell, monthHint, matchMember, codeTable, splitCell, textToCodes, duplicateCodes, type GridSlot } from "./src/lib/rotaGrid";
import { normalizeShiftSlot, toStoredSlot, validateShiftSlots } from "./src/components/ShiftTimingsEditor";
import { xlsxSheetNames, xlsxToRows, ROTA_MAX_COLS } from "./src/lib/rotaupload";

let passed = 0, failed = 0;
const t = (name: string, ok: boolean, extra = "") => { if (ok) passed++; else { failed++; console.log(`FAIL ${name}${extra ? " — " + extra : ""}`); } };

const days = Array.from({ length: 31 }, (_, i) => `${String(i + 1).padStart(2, "0")}-Dec`);
const row = (name: string, codes: string[]) => [name, ...Array.from({ length: 31 }, (_, i) => codes[i % codes.length])];
const sheet: string[][] = [
  ["Name", ...days],
  row("ARUN", ["G1", "G1", "O", "N1"]),
  row("BEENA", ["A", "N1", "N1", "O", "L"]),
  row("PRINCE P", ["M", "12HR", "O"]),
  row("DIVYA", ["M/N1", "HC", "CL"]),
  [""],                                   // gap before the second group
  row("ELDHO", ["A", "M", "O"]),
  row("UNKNOWN PERSON", ["M", "O"]),
];
const slots: GridSlot[] = [
  { id: "g1", name: "General", start: "08:00", end: "16:00", codes: ["G1"] },
  { id: "m", name: "Morning", start: "08:00", end: "14:00", codes: ["M"] },
  { id: "a", name: "Afternoon", start: "14:00", end: "20:00", codes: ["A"] },
  { id: "n1", name: "Night", start: "20:00", end: "08:00", codes: ["N1"] },
  { id: "h12", name: "12-hour", start: "08:00", end: "20:00", codes: ["12HR", "12H"] },
  { id: "off", name: "Off", offDuty: true, codes: ["O", "L", "CL", "CO"] },
];
const members = [
  { email: "arun@x.in", name: "Arun Kumar" }, { email: "beena@x.in", name: "Beena" },
  { email: "prince@x.in", name: "Prince Paul" }, { email: "divya@x.in", name: "Divya R" }, { email: "eldho@x.in", name: "Eldho" },
];

// ── dates ──
const dec = monthHint("DEC 26");
t("tab name 'DEC 26' → December 2026", dec.month === 12 && dec.year === 2026);
t("'nov 26 (2)' → November 2026", monthHint("nov 26 (2)").month === 11 && monthHint("nov 26 (2)").year === 2026);
t("'01-Dec' with tab year → 2026-12-01", parseDateCell("01-Dec", dec) === "2026-12-01");
t("'31-D' cut off header still not a date (no guess)", parseDateCell("31-D", dec) === "");
t("'1/12/2026' read day-first (India)", parseDateCell("1/12/2026", {}) === "2026-12-01");
t("Excel date '2026-12-05' kept", parseDateCell("2026-12-05", {}) === "2026-12-05");
t("Excel serial number read as date", parseDateCell("46361", {}) === "2026-12-05", parseDateCell("46361", {}));
t("bare day number needs a month hint", parseDateCell("5", {}) === "" && parseDateCell("5", dec) === "2026-12-05");
t("impossible date refused", parseDateCell("31-Nov", dec) === "");

// ── grid ──
const g = parseGrid(sheet, "DEC 26")!;
t("grid found: 31 days from the header row", !!g && g.dates.length === 31 && g.dates[0] === "2026-12-01" && g.dates[30] === "2026-12-31");
t("both staff groups read, blank row skipped", g.names.length === 6 && g.names.includes("ELDHO"));
t("not a grid (list rota) → null, falls back to the list reader", parseGrid([["Date", "Shift", "Doctor"], ["2026-12-01", "Morning", "Arun"]], "") === null);

// ── short forms ──
t("cell with two duties split", splitCell("M/N1").join() === "M,N1" && splitCell(" n 1 ").join() === "N1");
t("short forms typed loosely are cleaned", textToCodes("m, n1 ; 12 hr, M").join() === "M,N1,12HR");
t("same short form on two shifts is flagged", duplicateCodes([{ id: "a", name: "A", codes: ["M"] }, { id: "b", name: "B", codes: ["m"] }]).join() === "M");
t("off-duty slot's short forms mean no duty", codeTable(slots).get("CL") === "" && codeTable(slots).get("N1") === "n1");

const r = gridToShifts(g, slots, members);
const arun = r.shifts.filter((s) => s.doctorEmail === "arun@x.in");
t("G1 → General 08:00–16:00 IST", arun[0].shiftType === "General" && arun[0].startIso === "2026-12-01T02:30:00.000Z" && arun[0].endIso === "2026-12-01T10:30:00.000Z");
const night = arun.find((s) => s.code === "N1")!;
t("N1 is overnight: ends next morning", night.date === "2026-12-04" && night.endIso === "2026-12-05T02:30:00.000Z");
t("night on 31 Dec ends 1 Jan", r.shifts.some((s) => s.date === "2026-12-31" && s.code === "N1" && s.endIso.startsWith("2027-01-01")));
t("O / L / CL cells are not duties", !r.shifts.some((s) => ["O", "L", "CL"].includes(s.code)) && r.offCells > 0);
t("12HR read with its own times", r.shifts.some((s) => s.code === "12HR" && s.startIso.endsWith("02:30:00.000Z") && s.endIso.endsWith("14:30:00.000Z")));
t("'M/N1' cell → two duties the same day", r.shifts.filter((s) => s.doctorEmail === "divya@x.in" && s.date === "2026-12-01").length === 2);
t("unknown short form reported with count + example, NOT guessed", r.unknownCodes.length === 1 && r.unknownCodes[0].code === "HC" && r.unknownCodes[0].count > 0 && !r.shifts.some((s) => s.code === "HC"));
t("name not in the team reported, NOT guessed", r.unmatchedNames.length === 1 && r.unmatchedNames[0].name === "UNKNOWN PERSON" && !r.shifts.some((s) => s.doctorName === "UNKNOWN PERSON"));

// admin answers once (saved meaning + name)
const r2 = gridToShifts(g, slots, members, { codes: { HC: "off" }, aliases: { "unknown person": "eldho@x.in" } });
t("after saying HC = not a duty: no unknown codes", r2.unknownCodes.length === 0);
t("after saying who a name is: their duties are sent", r2.unmatchedNames.length === 0 && r2.shifts.some((s) => s.doctorEmail === "eldho@x.in" && s.code === "M" && s.date === "2026-12-01"));
const r3 = gridToShifts(g, slots, members, { aliases: { "unknown person": "" } });
t("'not in the ErMate team' → skipped quietly", r3.unmatchedNames.length === 0 && !r3.shifts.some((s) => s.doctorName === "UNKNOWN PERSON"));
t("a shift's own short form wins over a saved meaning", codeTable(slots, { M: "off" }).get("M") === "m");

// names
t("'PRINCE P' ↔ 'Prince Paul'", matchMember("PRINCE P", members) === "prince@x.in");
t("'Dr. Beena' ↔ 'Beena'", matchMember("Dr. Beena", members) === "beena@x.in");
t("ambiguous first name → not guessed", matchMember("ANU", [{ email: "a1@x.in", name: "Anu K" }, { email: "a2@x.in", name: "Anu M" }]) === "");

// shift timings editor keeps short forms
const slot = normalizeShiftSlot({ id: "x", name: "Night", time: "20:00 - 08:00", codes: ["n1", "N 1", "nt"] });
t("editor: short forms kept and cleaned", slot.codes!.join() === "N1,NT" && toStoredSlot(slot).codes!.join() === "N1,NT");
t("editor: the same short form on two shifts blocks saving", validateShiftSlots([{ ...slot }, { id: "y", name: "Other", start: "08:00", end: "14:00", time: "", color: "", codes: ["N1"] }]).some((e) => /used for two shifts/.test(e)));
t("month grid fits (≥ 33 columns)", ROTA_MAX_COLS >= 33);

// wiring
const modal = readFileSync("src/components/shared/WorkspaceRotaSyncModal.tsx", "utf8");
t("Excel / CSV / Google Sheet: grid read directly (no AI) when it is a grid", /const g = parseGrid\(rows, hint\)/.test(modal) && /readRows\(rows, file\.name\)/.test(modal));
t("photo / PDF: AI only transcribes the table, team short forms decide meaning", /mode: "table"/.test(modal) && /knownCodes/.test(modal));
t("multi-tab workbook: pick the tab (this month suggested)", /xlsxSheetNames\(bytes\)/.test(modal) && /rota-tab-picker/.test(modal));
t("Send blocked until every unknown short form is answered", /unresolvedCodes\.length === 0/.test(modal));
t("Replace blocked while names are undecided", /disabled=\{skipped > 0 \|\| undecidedNames\.length > 0\}/.test(modal));
const server = readFileSync("server.ts", "utf8");
t("server transcription prompt: no interpreting, no guessing", /Do not interpret, expand, translate or correct anything/.test(server));
const routes = readFileSync("server/routes/team.routes.ts", "utf8");
t("saved meanings: editors only; names only to this team's verified members", /router\.post\("\/rota\/settings"[\s\S]{0,300}rotaEditor\(req\.user!\.uid\)/.test(routes) && /email === "" \|\| emails\.has\(email\)/.test(routes));
const board = readFileSync("src/components/TeamRosterBoard.tsx", "utf8");
t("asked at the start: set-up card until the team has short forms", /rota-codes-setup/.test(board) && /First, tell ErMate your rota's short forms/.test(board));

(async () => {
  // xlsx tab names on a real workbook fixture
  const up = readFileSync("verify_rota_upload.ts", "utf8");
  const b64 = /XLSX_B64\s*=\s*"([^"]+)"/.exec(up)?.[1];
  if (b64) {
    const bytes = new Uint8Array(Buffer.from(b64, "base64"));
    const names = await xlsxSheetNames(bytes);
    t("workbook tab names read", names.length >= 1 && names.every((n) => typeof n === "string" && n.length > 0), names.join());
    t("first tab still the default", (await xlsxToRows(bytes)).length > 0 && JSON.stringify(await xlsxToRows(bytes, 0)) === JSON.stringify(await xlsxToRows(bytes)));
  } else t("xlsx fixture found", false);
  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();