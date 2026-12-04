import { authenticatedFetch } from "./authenticatedFetch";
import { createGoogleCalendarEvent, updateGoogleCalendarEvent, deleteGoogleCalendarEvent, getCalendarOwner, findEventByPrivateProp } from "./googleCalendar";
import { fetchTeamDuties } from "./rotashifts";
import { planCalendarSync, runCalendarActions, CalDuty, CalLink, CalSummary } from "../lib/calendarReconcile";
import { ROTA_PING_LEAD_MIN } from "../lib/rotasync";

/**
 * Optional Google Calendar sync for the team rota (Rota Part 2C, 4 Dec 2026). NEW FILE.
 * Runs in the admin's browser with their Google sign-in. ErMate stays the source of truth; this only makes the
 * admin's Google Calendar match it for the chosen dates (create / update / cancel / retry — no duplicates).
 */
export interface RotaCalendarResult extends CalSummary { owner: string; otherOwners: string[]; linkSaveError: string }

export async function syncRotaCalendar(token: string, from: string, to: string, nameOf: (email: string) => string,
  onProgress?: (done: number, total: number) => void): Promise<RotaCalendarResult> {
  const owner = await getCalendarOwner(token);
  if (!owner) throw new Error("Could not tell which Google account is connected.");
  const { duties } = await fetchTeamDuties(from, to);
  const res = await authenticatedFetch(`/api/team/rota/calendar-links?owner=${encodeURIComponent(owner)}&from=${from}&to=${to}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Could not load Calendar links.");
  const links: CalLink[] = Array.isArray(data.links) ? data.links : [];

  const payload = (d: CalDuty) => ({
    summary: `ER Shift: ${d.shiftType} - ${nameOf(d.doctorEmail)}`,
    description: `Rota sent from ErMate\nShift: ${d.shiftType}\nChanges are made in ErMate — this event is updated automatically.`,
    startDateTime: d.startIso, endDateTime: d.endIso, timeZone: "Asia/Kolkata",
    attendeesEmails: [d.doctorEmail], reminderMinutes: ROTA_PING_LEAD_MIN,
    privateProps: { ermateDutyId: d.id },
  });
  const actions = planCalendarSync(duties.map((d) => ({ id: d.id, doctorEmail: d.doctorEmail, shiftType: d.shiftType, startIso: d.startIso, endIso: d.endIso })), links);
  const sum = await runCalendarActions(actions, {
    create: async (d) => {
      // Safety net: if this calendar already has an event for this duty (e.g. links were not saved last time),
      // update that one instead of inviting again.
      const existing = await findEventByPrivateProp(token, "ermateDutyId", d.id);
      if (existing) {
        const u = await updateGoogleCalendarEvent(token, existing, payload(d));
        if (u.success) return { success: true, eventId: existing };
      }
      const r = await createGoogleCalendarEvent(token, payload(d));
      return { ...r, authExpired: /401|invalid credentials|expired/i.test(r.error || "") };
    },
    update: (eventId, d) => updateGoogleCalendarEvent(token, eventId, payload(d)),
    remove: (eventId) => deleteGoogleCalendarEvent(token, eventId),
  }, onProgress);

  let linkSaveError = "";
  for (let i = 0; i < sum.links.length; i += 300) {
    const r = await authenticatedFetch("/api/team/rota/calendar-links", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ owner, links: sum.links.slice(i, i + 300) }),
    }).catch(() => null);
    if (!r || !r.ok) linkSaveError = "Calendar was updated, but ErMate could not save its records. Running the sync again is safe — it finds the existing events.";
  }
  return { ...sum, owner, otherOwners: Array.isArray(data.otherOwners) ? data.otherOwners : [], linkSaveError };
}