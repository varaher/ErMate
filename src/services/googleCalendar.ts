import { signInWithPopup, GoogleAuthProvider } from "firebase/auth";
import { auth, googleProvider } from "../firebase";

// In-memory token cache (never stored in localStorage or sessionStorage)
let cachedCalendarToken: string | null = null;

export function getCachedCalendarToken(): string | null {
  return cachedCalendarToken;
}

export function clearCachedCalendarToken(): void {
  cachedCalendarToken = null;
}

/**
 * Prompt user to sign in or authorize Google Calendar scopes via Firebase GoogleAuthProvider.
 */
export async function authenticateGoogleCalendar(): Promise<string> {
  if (cachedCalendarToken) {
    return cachedCalendarToken;
  }

  const calendarProvider = new GoogleAuthProvider();
  calendarProvider.setCustomParameters({ prompt: "select_account" });
  calendarProvider.addScope("https://www.googleapis.com/auth/calendar.events");

  try {
    const result = await signInWithPopup(auth, calendarProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error("Could not retrieve Google Calendar access token from login result.");
    }
    cachedCalendarToken = credential.accessToken;
    return cachedCalendarToken;
  } catch (err: any) {
    console.error("[Google Calendar Auth Error]:", err);
    throw new Error(err?.message || "Failed to authenticate with Google Calendar.");
  }
}

export interface GoogleCalendarEventPayload {
  summary: string;
  description?: string;
  location?: string;
  startDateTime: string; // ISO String or YYYY-MM-DD format
  endDateTime: string;   // ISO String or YYYY-MM-DD format
  timeZone?: string;
  attendeesEmails?: string[];
    reminderMinutes?: number;
  /** Part 2C: private tags stored on the event (e.g. the ErMate duty id) so ErMate can find it again. */
  privateProps?: Record<string, string>;
}

/**
 * Creates a calendar event on the user's primary Google Calendar.
 */
export async function createGoogleCalendarEvent(
  accessToken: string,
  event: GoogleCalendarEventPayload
): Promise<{ success: boolean; eventId?: string; htmlLink?: string; error?: string }> {
  try {
    const isAllDay = !event.startDateTime.includes("T");
    const payload: any = {
      summary: event.summary,
      description: event.description || "Created via ErMate Emergency Medicine System",
      location: event.location || "Emergency Department",
      start: isAllDay
        ? { date: event.startDateTime }
        : { dateTime: event.startDateTime, timeZone: event.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone },
      end: isAllDay
        ? { date: event.endDateTime }
        : { dateTime: event.endDateTime, timeZone: event.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone },
    };

  if (event.reminderMinutes && event.reminderMinutes > 0 && !isAllDay) {
      payload.reminders = { useDefault: false, overrides: [{ method: "popup", minutes: event.reminderMinutes }] };
    }
 
    if (event.attendeesEmails && event.attendeesEmails.length > 0) {
      payload.attendees = event.attendeesEmails.map(email => ({ email }));
    }
    if (event.privateProps) payload.extendedProperties = { private: event.privateProps };

    const response = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMsg = errorData?.error?.message || `Google Calendar API returned status ${response.status}`;
      // If token expired or invalid, clear cache
      if (response.status === 401) {
        clearCachedCalendarToken();
      }
      return { success: false, error: errorMsg };
    }

    const data = await response.json();
    return {
      success: true,
      eventId: data.id,
      htmlLink: data.htmlLink,
    };
  } catch (err: any) {
    console.error("[Google Calendar API Error]:", err);
    return {
      success: false,
      error: err?.message || "Failed to reach Google Calendar API.",
    };
  }
}

/** Part 2C: update an existing event (time, title, attendees). 404/410 → { gone: true } so the caller can recreate. */
export async function updateGoogleCalendarEvent(
  accessToken: string, eventId: string, event: GoogleCalendarEventPayload,
): Promise<{ success: boolean; gone?: boolean; error?: string; authExpired?: boolean }> {
  try {
    const payload: any = {
      summary: event.summary,
      description: event.description || "Created via ErMate Emergency Medicine System",
      location: event.location || "Emergency Department",
      start: { dateTime: event.startDateTime, timeZone: event.timeZone || "Asia/Kolkata" },
      end: { dateTime: event.endDateTime, timeZone: event.timeZone || "Asia/Kolkata" },
      attendees: (event.attendeesEmails || []).map((email) => ({ email })),
      status: "confirmed",
    };
    if (event.reminderMinutes && event.reminderMinutes > 0) payload.reminders = { useDefault: false, overrides: [{ method: "popup", minutes: event.reminderMinutes }] };
    const r = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`, {
      method: "PATCH", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    if (r.status === 404 || r.status === 410) return { success: false, gone: true };
    if (!r.ok) {
      if (r.status === 401) clearCachedCalendarToken();
      const e = await r.json().catch(() => ({}));
      return { success: false, error: e?.error?.message || `Google Calendar returned ${r.status}`, authExpired: r.status === 401 };
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || "Failed to reach Google Calendar." };
  }
}

/** Part 2C: find an event this calendar already has for an ErMate duty (safety net against duplicates). */
export async function findEventByPrivateProp(accessToken: string, key: string, value: string): Promise<string> {
  try {
    const q = new URLSearchParams({ privateExtendedProperty: `${key}=${value}`, showDeleted: "false", maxResults: "5", singleEvents: "true" });
    const r = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!r.ok) return "";
    const d = await r.json().catch(() => ({}));
    const ev = (Array.isArray(d?.items) ? d.items : []).find((e: any) => e?.status !== "cancelled");
    return ev?.id ? String(ev.id) : "";
  } catch { return ""; }
}

/** Part 2C: cancel (delete) an event and tell its attendees. Already gone (404/410) counts as done. */
export async function deleteGoogleCalendarEvent(accessToken: string, eventId: string): Promise<{ success: boolean; error?: string; authExpired?: boolean }> {
  try {
    const r = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`, {
      method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (r.ok || r.status === 404 || r.status === 410) return { success: true };
    if (r.status === 401) clearCachedCalendarToken();
    const e = await r.json().catch(() => ({}));
    return { success: false, error: e?.error?.message || `Google Calendar returned ${r.status}`, authExpired: r.status === 401 };
  } catch (err: any) {
    return { success: false, error: err?.message || "Failed to reach Google Calendar." };
  }
}

/** Part 2C: which Google account's calendar this token writes to (the primary calendar id is its email). */
export async function getCalendarOwner(accessToken: string): Promise<string> {
  const r = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary", { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!r.ok) { if (r.status === 401) clearCachedCalendarToken(); throw new Error(r.status === 401 ? "Google sign-in expired. Connect Google again." : "Could not reach Google Calendar."); }
  const d = await r.json().catch(() => ({}));
  return String(d?.id || "").toLowerCase();
}

/**
 * Fetches upcoming events from user's Google Calendar.
 */
export async function getUpcomingGoogleCalendarEvents(
  accessToken: string,
  maxResults: number = 10
): Promise<{ success: boolean; events?: any[]; error?: string }> {
  try {
    const nowISO = new Date().toISOString();
    const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(
      nowISO
    )}&singleEvents=true&orderBy=startTime&maxResults=${maxResults}`;

    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      if (response.status === 401) {
        clearCachedCalendarToken();
      }
      return { success: false, error: errorData?.error?.message || `Status ${response.status}` };
    }

    const data = await response.json();
    return { success: true, events: data.items || [] };
  } catch (err: any) {
    return { success: false, error: err?.message || "Failed to fetch calendar events." };
  }
}