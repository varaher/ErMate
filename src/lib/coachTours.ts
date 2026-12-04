/**
 * Page walkthroughs ("coach marks"): which steps each page shows, and the one-time-seen flags.
 * Pure data and storage helpers. No Firebase, no clinical data.
 *
 * MANDATORY RULE: every new user-facing feature ships with a tip here.
 *  1. Add a step to the right tour with `v` = the next version number for that tour and `feature` = a short name.
 *  2. Add the same name to REQUIRED_FEATURES in verify_feature_tips.ts.
 *  3. Doctors who already finished the tour see ONLY the steps newer than what they have seen. New doctors see all.
 * verify_feature_tips.ts fails the update if a feature has no tip, or a tip points at something that is not in the app.
 */

export interface CoachTarget {
  /** CSS selector (comma list allowed). The first VISIBLE match is lit. */
  sel: string;
  /** Optional: only match elements whose text contains this. */
  text?: string;
}

export interface CoachStep {
  id: string;
  /** No target = a centred card (page introduction). A missing target on screen = the step is skipped. */
  target?: CoachTarget;
  title: string;
  body: string;
  /** Tour version this step was added in. Omitted = 1. Returning doctors only see steps newer than what they saw. */
  v?: number;
  /** Short name of the feature this step announces (checked by verify_feature_tips.ts). */
  feature?: string;
}

export type TourId = "home" | "cases" | "handover" | "learn" | "more" | "scribe" | "protocols" | "icu" | "icunote" | "icucases" | "icuhandover" | "icurounds" | "icutrends" | "preview";

/** App tab id -> tour shown the first time that tab is opened. */
export const TAB_TO_TOUR: Record<string, TourId> = {
  dashboard: "home",
  cases: "cases",
  handover: "handover",
  learn: "learn",
  more: "more",
   scribe: "scribe",
  icu: "icu",
  // In ICU mode the app passes these ids for the Cases and Handover tabs.
  icucases: "icucases",
  icuhandover: "icuhandover",
};

export const TOURS: Record<TourId, CoachStep[]> = {
  home: [
    { id: "shift", target: { sel: '[data-coach="shift"]' }, title: "Start your shift", body: "Check in when your duty begins. Cases you create are tied to your shift, so handover stays accurate. Off shift, records are locked." },
    { id: "new-patient", target: { sel: '[data-coach="new-patient"]' }, title: "New Patient", body: "Tap here to start a case. Type it in manually, or let AI triage ask the questions. ErMate then opens a case sheet for you to work in." },
    { id: "voice-scribe", target: { sel: '[data-coach="voice-scribe"]' }, title: "Voice Scribe", body: "Prefer talking? Dictate a short summary in your own language. ErMate listens and fills the case sheet for you to review before you save." },
    { id: "quick-tools", target: { sel: '[data-coach="quick-tools"]' }, title: "Quick tools", body: "ER Guide for protocols and drugs, pediatric dosing by weight, and SBAR shift handover. All one tap away at the bedside." },
    { id: "discharge-paste", v: 5, feature: "discharge-paste", target: { sel: '[data-coach="discharge-paste"]' }, title: "Discharge summary from any sheet", body: "Tap Discharge Summary, paste a case sheet from any EMR or paper note, and ErMate prepares the summary for you to review. Nothing is saved until you save it. Dictate and photo are one tap away." },
    { id: "discharge-list", v: 1, feature: "discharge-list", target: { sel: '[data-coach="discharge-list"]' }, title: "Your discharge summaries", body: "Every summary you prepare is listed here for 24 hours, marked Not saved, Draft or Finalised. Tap one to open, edit, print or copy. After 24 hours it stays in the patient's case record." },
    { id: "drug-dilutions", v: 6, feature: "drug-dilutions", target: { sel: '[data-coach="drug-dilutions"]' }, title: "Drug dilutions", body: "Pick Adult or Paediatric, set the weight, tap a drug. See how to make the infusion, the final strength and the pump rate in ml/h. Change the drug in the syringe to match your stock. Reference only." },
    { id: "stats", target: { sel: '[data-coach="stats"]' }, title: "Your ED at a glance", body: "Active, waiting and today's patients update as you work." },
    { id: "plan-banner", v: 3, feature: "plan-banner", target: { sel: '[data-coach="plan-banner"]' }, title: "Your plan", body: "This strip shows your trial days left or plan status. ErMate also reminds you with a pop-up when 14, 7, 3 and 1 days are left. Tap View plans any time to see options or activate." },
    { id: "free-pro", v: 7, feature: "free-pro", title: "ErMate Free and Pro", body: "Manual case sheets, discharge summaries, saving, print, Copy to EMR, your log book and Drug dilutions are free forever. Pro unlocks the full ER Guide, handover, ICU mode, simulations and analytics. AI tools use credits on either plan." },
        { id: "mode-switch", v: 4, feature: "mode-switch", target: { sel: '[data-coach="mode-switcher"]' }, title: "ER, ICU or OPD", body: "Switch ErMate's mode here. ICU opens your ICU beds with daily notes and FAST HUGS. ErMate remembers your choice and opens that mode next time. OPD is coming soon." },
    { id: "mate-alerts", v: 3, feature: "mate-alerts", title: "MATE alerts on your patients", body: "When saved vitals are in the red range, the patient card blinks and MATE alerts you (aloud if MATE voice is on) every 15 min until you tap Seen. Amber means abnormal: if no new reading is logged in 1 hour, the card blinks again. Log a new reading to clear it. A prompt, not a monitor." },
    { id: "nav-cases", target: { sel: '[data-coach="nav-cases"]' }, title: "Cases", body: "Every patient you have seen. Open a case to edit it, print the case sheet, Copy to EMR, or write the discharge summary." },
    { id: "nav-scribe", target: { sel: '[data-coach="nav-scribe"]' }, title: "Ask ErMate", body: "Talk through a case or ask a clinical question. Good for a second opinion while you work." },
    { id: "nav-handover", target: { sel: '[data-coach="nav-handover"]' }, title: "Handover", body: "Prepare a handover for the next team from your active cases, so nothing is missed at shift change." },
    { id: "nav-learn", target: { sel: '[data-coach="nav-learn"]' }, title: "Learn", body: "ER Guide, references, simulations and trivia for the time between patients." },
    { id: "nav-more", target: { sel: '[data-coach="nav-more"]' }, title: "More", body: "Plan and credits, profile, settings, and your Log Book. You can replay this walkthrough from here any time." },
  ],
  cases: [
    { id: "registry", target: { sel: "#cases-list-container h1" }, title: "Your case registry", body: "All saved patients are listed here. Search, open a case, print it, or write the discharge summary." },
    { id: "triage-case", target: { sel: "#cases-list-container button", text: "Standard Triage Case" }, title: "Standard case", body: "Starts a full case with AI triage and intake." },
    { id: "quick-case", target: { sel: "#cases-list-container button", text: "Quick Case" }, title: "Quick Case", body: "A short form for a fast entry when the department is busy. Complete the sheet later." },
    { id: "search", target: { sel: "#cases-list-container input" }, title: "Find a patient", body: "Search by name, complaint or ER number, and filter the list." },
    { id: "critical-badge", v: 2, feature: "critical-badge", title: "Red CRITICAL badge", body: "When saved vitals cross a danger limit (for example low BP, very high heart rate, low SpO2 or GCS 8 or less), a red badge appears on that patient on Home, Cases, Handover and the case sheet. It is a prompt to look at the patient, not a diagnosis." },
    { id: "emr-field-copy", v: 3, feature: "emr-field-copy", title: "Copy to EMR, box by box", body: "Hospital EMR has separate boxes (complaints, HOPI, examination, plan)? Open a case and tap EMR fields, or the case sheet menu: Copy to EMR, field by field. Copy each part, or tap Copy next to go box by box. Set your EMR's boxes once in My EMR layout. One notes box? Use Full case sheet." },
    { id: "er-record-hpi", v: 6, feature: "er-record-hpi", title: "Your hospital's case record", body: "Adult ER case sheets now print and copy in the Initial Assessment and ED Case Record format. When you preview, ErMate writes the HPI from everything recorded in the case, using only what was documented. Edited the HPI yourself? It is kept. Tap Rewrite HPI from case in the case sheet to refresh it." },
    { id: "discharge-outcome", v: 1, feature: "discharge-outcome", title: "Discharge, referral, LAMA or death", body: "In the discharge summary, choose the Disposition. For a referral, LAMA or death, fill the details box that opens (who was counselled, LAMA form time, referred to, time and cause of death). They write the last paragraph of the Course in Hospital. Finalise waits until the needed details are recorded." },
  ],
  handover: [
    { id: "intro", title: "Shift handover", body: "Build a clear handover for the next doctor. Review everything before you hand over." },
    { id: "choice-cards", v: 2, feature: "handover-choice", title: "Two ways to start", body: "Pick \"Patients in ErMate\" to tick patients you already added, or \"Paste from hospital EMR\" to paste an existing handover and let ErMate organise it." },
    { id: "handover-booklet", v: 4, feature: "handover-booklet", target: { sel: '[data-coach="handover-booklet"]' }, title: "Print as Book", body: "ErMate prints the handover as a numbered A5 book. Print A4 landscape, double-sided, flip on the SHORT edge. Fold each sheet in half with its first page outside, stack in order and staple along the fold. No printer Booklet option needed." },
    { id: "share-whatsapp", v: 3, feature: "whatsapp-share", target: { sel: '[data-coach="share-whatsapp"]' }, title: "Share on WhatsApp", body: "Send the handover through your own WhatsApp. Patient names are left out unless you switch them on. The discharge summary has the same button. Send only to the receiving team or the patient." },
    { id: "compile", target: { sel: "#handover-section h3", text: "Compile Sheet" }, title: "Compile the sheet", body: "Pulls your active patients into one handover sheet. Edit any cell, then print or share." },
  ],
  learn: [
    { id: "sections", target: { sel: '[data-testid="learn-side-nav"]' }, title: "Learn sections", body: "ER Guide, EM Reference, Simulations, Trivia and your Clinical Memory Log. Tap any to switch." },
    { id: "erguide", target: { sel: '[data-testid="learn-nav-erguide"]' }, title: "ER Guide", body: "Presentation-based pathways, drugs, RSI and sedation. Open it when you meet a patient and want the next step." },
    { id: "classroom", target: { sel: '[data-testid="learn-nav-classroom"]' }, title: "Classroom", body: "Residents can open the Google Classroom portal from here." },
  ],
  scribe: [
    { id: "ask-critical", v: 2, feature: "mate-critical-query", title: "Ask who is critical", body: "Say or type \"who is critical?\" and ErMate lists the patients whose saved vitals are in the danger range. When you apply new vitals, a red message tells you if a patient has just become critical." },
    { id: "auto-bed", v: 3, feature: "mate-auto-bed", title: "MATE picks the bed", body: "Paste a case sheet or start dictating without a bed, and MATE starts a new case in the lowest free bed and tells you which. Wrong bed? Tap Change bed or say \"move to Bed 9\". It never overwrites another patient." },
    { id: "edit-capture", v: 5, feature: "edit-capture", title: "Fix before you preview", body: "Under each dictation, tap Edit before preview. Correct anything heard wrongly, add what is missing, and add or remove drugs, labs and tests. The Discharge only tab adds course, medications and follow-up. Nothing is saved until you apply the preview." },
    { id: "mate-voice", v: 2, feature: "mate-voice", target: { sel: '[data-coach="mate-voice"]' }, title: "Hear replies spoken", body: "This speaker button makes ErMate read its replies aloud. It starts off. Tap it to turn on, tap again to turn off. Your choice is remembered on this device." },
  ],
  icu: [
    { id: "icu-intro", feature: "icu-mode", title: "ICU mode", body: "Your ICU beds, unit by unit. Each patient's whole ICU stay lives here: admission note, daily notes, FAST HUGS, lines, timed tasks and the final outcome." },
    { id: "icu-switch", target: { sel: '[data-coach="mode-switcher"]' }, title: "Back to ER any time", body: "Tap ER to return to the emergency dashboard. ErMate opens the mode you used last." },
    { id: "icu-add-unit", target: { sel: '[data-coach="icu-add-unit"]' }, title: "Add your units", body: "Add each ICU you work in, for example MICU 1, Neuro ICU or CCU, with its number of beds." },
    { id: "icu-units", target: { sel: '[data-coach="icu-units"]' }, title: "Switch units", body: "Tap a unit to see its beds. Use + to add another unit." },
    { id: "icu-beds", target: { sel: '[data-coach="icu-beds"]' }, title: "Beds", body: "Tap Admit on an empty bed. Tap a patient to open the note. Amber badges show FAST HUGS items not reviewed and orders to clarify." },
    { id: "icu-rounds-start", v: 2, feature: "icu-rounds", target: { sel: '[data-coach="icu-start-rounds"]' }, title: "Start rounds", body: "Walk the unit bed by bed. Each bed shows its problems, new results since the last note, and what to address this round. Tap Next to move on." },
    { id: "icu-discharge-paste", v: 2, feature: "icu-discharge-paste", target: { sel: '[data-coach="icu-discharge-paste"]' }, title: "Discharge summary", body: "Paste a case sheet here and ErMate prepares the discharge summary for review. Same as on the ER home screen. Nothing is saved until you save it." },
  ],
  icunote: [
    { id: "icu-speak", feature: "icu-scribe", target: { sel: '[data-coach="icu-dictate"]' }, title: "Speak the case", body: "Dictate naturally, in any order. ErMate sorts it into problems, progress, exam, plan, FAST HUGS, tasks and lines, and shows a full preview. Nothing is saved until you tap Apply." },
    { id: "icu-fasthugs", feature: "icu-fasthugs", target: { sel: '[data-coach="icu-fasthugs-tab"]' }, title: "FAST HUGS BID", body: "All 11 daily checks in one list. Amber means not reviewed. Items are never filled automatically: dictate them, or mark Not applicable with a reason." },
    { id: "icu-preview", v: 2, feature: "icu-emr-copy", target: { sel: '[data-coach="icu-preview-tab"]' }, title: "Preview, sign, Copy to EMR", body: "See the finished note, copy the whole note or one section at a time into your hospital EMR, then sign. Tap Edit all sections to fix any wording in one window first. A signed note cannot be edited." },
    { id: "icu-nothing-guessed", title: "Nothing is guessed", body: "Empty sections say Not documented. Unclear orders, such as a drug without a dose, are flagged for you to clarify. Day 2 onwards, problems and lines carry forward marked Confirm." },
    { id: "icu-note-partners", v: 2, feature: "icu-thinking-partners", target: { sel: '[data-coach="icu-note-partners"]' }, title: "Discuss, 7-lens, Trends", body: "Discuss this patient or run 7-lens teaching rounds on the whole ICU stay. Names and UHID are never sent to the AI, and its answers never change the note. Trends charts every documented value across the stay." },
  ],
  icurounds: [
    { id: "icu-rounds-address", target: { sel: '[data-coach="icu-rounds-address"]' }, title: "To address this round", body: "Taken from the latest note: overdue tasks, orders to clarify, FAST HUGS items not reviewed, and carried-forward items not yet confirmed." },
    { id: "icu-rounds-partners", feature: "icu-trends", target: { sel: '[data-coach="icu-rounds-partners"]' }, title: "Thinking partners and trends", body: "Discuss or 7-lens use this bed's whole stay. Trends plots only documented values: the line breaks where nothing was recorded, and a hollow dot means the time was not stated." },
  ],
  icutrends: [
    { id: "icu-trends-window", feature: "icu-trends-window", target: { sel: '[data-coach="icu-trends-window"]' }, title: "Pick the time window", body: "Choose 24 h, 7 days or Whole stay. Only values that were documented are plotted. The line breaks where nothing was recorded." },
  ],
  preview: [
    { id: "preview-edit", feature: "preview-edit", target: { sel: '[data-coach="preview-edit"]' }, title: "Edit right here", body: "Tap Edit, then tap any line and type — every field, including the ones that say Not documented. Your changes show in the preview, in Copy to EMR and in the saved case sheet. Nothing is saved until you tap Apply." },
  ],
  icucases: [
    { id: "icu-cases", feature: "icu-cases", target: { sel: '[data-coach="icu-cases-list"]' }, title: "ICU cases", body: "Every ICU patient, in the ICU now or shifted out. Search, open their notes, or copy a note to your EMR. Switch to ER to see your ER cases." },
  ],
  icuhandover: [
    { id: "icu-handover", feature: "icu-handover", target: { sel: '[data-coach="icu-handover-list"]' }, title: "ICU handover (ISBAR)", body: "Tick the beds to hand over. Each patient is set out as Identify, Situation, Background, Assessment and Recommendation, taken only from the latest note. Pending tasks, orders to clarify and FAST HUGS gaps go under Recommendation." },
    { id: "icu-handover-share", target: { sel: '[data-coach="icu-handover-share"]' }, title: "Copy or WhatsApp", body: "Copy the handover or share it on WhatsApp. Patient names are hidden unless you switch them on." },
  ],
  protocols: [
    { id: "chips", v: 2, feature: "protocol-chips", target: { sel: '[data-testid="protocol-chips"]' }, title: "Jump to a section", body: "Tap a chip to go straight to that part of the protocol, such as investigations or disposition." },
    { id: "investigations", v: 2, feature: "protocol-investigations", target: { sel: '[data-testid="protocol-investigations-box"]' }, title: "Investigations at a glance", body: "The tests this protocol suggests are collected in one box so you can order them quickly." },
    { id: "handbook-links", v: 3, feature: "handbook-links", title: "ErMate Handbook", body: "Each topic opens with a red First 10 minutes box, then symptoms, pathophysiology, approach, differentials, treatment and disposition. Purple tiles and Open links take you to the linked topic; Back brings you here." },
    { id: "vent-graphics", v: 1, feature: "vent-graphics", title: "Ventilator graphics", body: "Open Airway & Ventilation › Ventilator graphics: 14 animated ventilator curves, normal and abnormal. Tap Show normal to compare, and read what you see, the common causes and what to do." },
    { id: "flag", v: 2, feature: "protocol-flag", target: { sel: '[data-testid="protocol-flag-step"]' }, title: "Flag a concern", body: "Think a step is wrong, outdated or unsafe? Tap Flag and tell us. Reviewers see it. Protocols marked Draft are still under review." },
  ],
  more: [
    { id: "menu", target: { sel: '[data-testid="more-side-nav"], [data-testid^="more-landing-"]' }, title: "Everything else", body: "Plan and credits, profile, notifications and Clinical Tools such as Log Book and Analytics live here." },
    { id: "team", v: 3, feature: "teams", target: { sel: '[data-coach="more-team"]' }, title: "Your ER team", body: "Open Team to edit your profile, hospital, team and shift timings, and to share the rota with your colleagues." },
    { id: "team-start", v: 4, feature: "team-start", target: { sel: '[data-coach="more-team"]' }, title: "Rota needs a team", body: "The rota, shift timings and team handover need a team. Open Team: the department lead taps Create team, colleagues tap Join with link. Your own cases stay private either way." },
        { id: "rota-sync", v: 5, feature: "rota-sync", target: { sel: '[data-coach="more-team"]' }, title: "Send the rota", body: "Team leads: in Team, tap Sync Google Calendar, then upload your rota (Excel, CSV, PDF or a photo) or use Google Sheets. Each doctor gets an ErMate notice and a reminder 30 minutes before each shift while ErMate is open." },
    { id: "hospital-team", v: 6, feature: "hospital-team-join", target: { sel: '[data-coach="more-team"]' }, title: "One team per hospital", body: "If your hospital already has a team, Team shows it with a Request to join button instead of Create team. The team's lead approves you." },
    { id: "role-requests", v: 6, feature: "team-role-requests", target: { sel: '[data-coach="more-team"]' }, title: "Role changes and HOD", body: "Need a new designation, or HOD? Ask from your profile's Role section. Your team's admins approve it. Team leads can also set anyone's role, including HOD, in Team, Members." },
    { id: "team-plan", v: 7, feature: "team-plan", target: { sel: '[data-coach="more-team"]' }, title: "Team plan ₹300 per doctor", body: "In Team, a Team Admin can pay ₹300 a month for every member in one payment, or a doctor can pay ₹300 for themselves. Nobody is charged twice: doctors who pay for themselves are left out of the admin's bill. Includes all Pro features; AI still uses credits." },
    { id: "team-switch", v: 8, feature: "team-switch", target: { sel: '[data-coach="more-team"]' }, title: "On ₹350? Switch to the Team Plan", body: "In Team, doctors on the ₹350 AutoPay can tap Switch to Team Plan. Your paid days are kept, future ₹350 charges stop, and your Team Admin pays only for the days after your plan ends (₹10 a day)." },
    { id: "team-guides", v: 10, feature: "team-guides", target: { sel: '[data-coach="more-team"]' }, title: "New: Team and Rota guides", body: "Team now shows How Teams works and How Rota works, and your own upcoming duties. Team Admins and Rota Managers set shift hours with time pickers. Sending a rota adds and updates duties; to redo dates, tick Replace, choose the dates and check the list before anything is cancelled." },
    { id: "duty-board", v: 11, feature: "duty-board", target: { sel: '[data-coach="more-team"]' }, title: "New: Duty board", body: "Team now shows a live duty board from the sent rota: who is scheduled now, who has checked in, and who has not. Being on the rota does not mark anyone present. Team Admins and Rota Managers can mark a doctor present, absent or off duty for a set time with a reason; the rota itself is not changed." },
    { id: "rota-planner", v: 12, feature: "rota-planner", target: { sel: '[data-coach="more-team"]' }, title: "New: Rota planner", body: "Team → Rota now has a planner with day, week and month views. Team Admins and Rota Managers can add a duty, change its time, give it to another doctor or cancel it, then Review & send — the same safe check as an uploaded rota." },
    { id: "team-notifications", v: 13, feature: "team-notifications", target: { sel: '[data-coach="more-team"]' }, title: "New: Team notifications", body: "Team now keeps a list of your rota changes — new, moved, given to you or cancelled duties — and team approvals, the same on every device. Choose your duty reminder: 15 min, 30 min or 1 hour before. Pop-ups work while ErMate is open." },
    { id: "rota-calendar-sync", v: 14, feature: "rota-calendar-sync", target: { sel: '[data-coach="more-team"]' }, title: "Google Calendar now stays in step", body: "Team Admins: when you change or cancel a duty, the doctor's Google Calendar event is updated or cancelled — no repeat invites. Use Sync Google Calendar in Team → Rota planner; tap Retry if anything failed. Calendar stays optional." },
    { id: "rota-short-forms", v: 15, feature: "rota-short-forms", target: { sel: '[data-coach="more-team"]' }, title: "Upload your own rota, as it is", body: "Team Admins: in Team → Rota → Shift timings, add your rota's short forms once (M, A, N1, G1, 12HR… and O, L, CL for off or leave). Then upload your Excel grid or a photo — ErMate reads every name and date with your short forms, and asks you once about any it doesn't know." },
    { id: "replay", target: { sel: '[data-testid="take-app-tour"]' }, title: "Replay the walkthrough", body: "Tap here to see all the page tips again." },
  ],
};

// ---------- seen-state (device storage, keyed by email) ----------
// Stored value = highest step version the doctor has seen on that page ("1" from the first release).
// Missing = never seen. A separate "off" flag records "Turn off all tips".

const PREFIX = "ermate_coach_v1_";
const norm = (email: string | null | undefined) => (email || "anon").trim().toLowerCase();
const keyFor = (email: string | null | undefined, tour: TourId) => `${PREFIX}${norm(email)}_${tour}`;
const offKey = (email: string | null | undefined) => `${PREFIX}${norm(email)}__off`;

export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

function defaultStore(): KV | null {
  try { return typeof localStorage !== "undefined" ? localStorage : null; } catch { return null; }
}

const stepVersion = (s: CoachStep) => s.v ?? 1;
export const tourVersion = (tour: TourId): number => TOURS[tour].reduce((m, s) => Math.max(m, stepVersion(s)), 1);

function seenVersion(email: string | null | undefined, tour: TourId, store: KV | null): number {
  try {
    const raw = store?.getItem(keyFor(email, tour));
    if (raw == null) return 0;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : 1;
  } catch { return 0; }
}

function tipsOff(email: string | null | undefined, store: KV | null): boolean {
  try { return store?.getItem(offKey(email)) === "1"; } catch { return false; }
}

/** Steps this doctor has not seen yet: everything for a new doctor, only newer steps for a returning one. */
export function unseenSteps(email: string | null | undefined, tour: TourId, store: KV | null = defaultStore()): CoachStep[] {
  if (tipsOff(email, store)) return [];
  const seen = seenVersion(email, tour, store);
  return TOURS[tour].filter((s) => stepVersion(s) > seen);
}

export function isTourSeen(email: string | null | undefined, tour: TourId, store: KV | null = defaultStore()): boolean {
  return unseenSteps(email, tour, store).length === 0;
}

export function markTourSeen(email: string | null | undefined, tour: TourId, store: KV | null = defaultStore()): void {
  try { store?.setItem(keyFor(email, tour), String(tourVersion(tour))); } catch { /* storage blocked: the tip may show again */ }
}

export function markAllToursSeen(email: string | null | undefined, store: KV | null = defaultStore()): void {
  (Object.keys(TOURS) as TourId[]).forEach((t) => markTourSeen(email, t, store));
  try { store?.setItem(offKey(email), "1"); } catch { /* ignore */ }
}

/** Replay: forget every page tour for this doctor so each shows again, new tips included. */
export function resetTours(email: string | null | undefined, store: KV | null = defaultStore()): void {
  try {
    (Object.keys(TOURS) as TourId[]).forEach((t) => store?.removeItem(keyFor(email, t)));
    store?.removeItem(offKey(email));
  } catch { /* ignore */ }
}

export function tourForTab(tab: string): TourId | null {
  return TAB_TO_TOUR[tab] ?? null;
}

/** A page that is not a tab (for example the Protocols reader) asks for its tour. CoachMarks listens. */
export const COACH_REQUEST_EVENT = "ermate:coach-request";
export function requestTour(tour: TourId): void {
  try { if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(COACH_REQUEST_EVENT, { detail: tour })); } catch { /* ignore */ }
}