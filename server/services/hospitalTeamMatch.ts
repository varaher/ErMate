/**
 * One team per hospital (Neeraj, 20 Nov 2026): once a hospital has a team, other doctors there
 * request to join it instead of creating a second one.
 *
 * Matching a doctor's hospital to an existing team:
 *  - both sides have a hospital-directory id (name + district + state) → the ids must be equal;
 *  - otherwise the hospital names must match (punctuation/case ignored) and, when both districts
 *    are known, the districts must match too (so "General Hospital" in two districts stay apart).
 * Only teams with at least one active member count; an abandoned team never blocks a hospital.
 */

/** Same normalisation as src/utils/hospitalDirectory.ts directoryKey(): "M.B.M. Hospital, Kochi" → "mbm-hospital-kochi". */
export function hospitalKey(text: unknown): string {
  return String(text || "")
    .toLowerCase()
    .replace(/[.'’`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}

export interface HospitalIdentity {
  nameKey: string;
  directoryId?: string;
  district?: string;
}

export function sameHospital(a: HospitalIdentity, b: HospitalIdentity): boolean {
  if (!a.nameKey && !a.directoryId) return false;
  if (a.directoryId && b.directoryId) return a.directoryId === b.directoryId;
  if (!a.nameKey || a.nameKey !== b.nameKey) return false;
  const da = hospitalKey(a.district);
  const dbk = hospitalKey(b.district);
  return !da || !dbk || da === dbk;
}

/** The doctor's hospital from their profile (users/{uid}). If a different hospital name is given, only the name is used. */
export function identityFromUser(user: any, overrideHospitalName?: string): HospitalIdentity {
  const profileName = String(user?.workplaceName || user?.hospitalLabel || user?.hospitalName || user?.hospital || "").trim();
  const name = String(overrideHospitalName || profileName).trim();
  const nameKey = hospitalKey(name);
  const sameAsProfile = !!profileName && hospitalKey(profileName) === nameKey;
  return {
    nameKey,
    directoryId: sameAsProfile && user?.hospitalDirectoryId ? String(user.hospitalDirectoryId) : undefined,
    district: sameAsProfile && user?.district ? String(user.district) : undefined,
  };
}

/** A team's hospital. Older teams didn't store directory/district, so the creator's profile fills the gap. */
export function identityFromTeam(team: any, creator?: any): HospitalIdentity {
  const nameKey = String(team?.hospitalNameKey || "") || hospitalKey(team?.hospitalName);
  const creatorMatches = !!creator && hospitalKey(creator.workplaceName || creator.hospitalLabel || creator.hospitalName || creator.hospital) === nameKey;
  return {
    nameKey,
    directoryId: team?.hospitalDirectoryId || (creatorMatches && creator.hospitalDirectoryId ? String(creator.hospitalDirectoryId) : undefined),
    district: team?.district || (creatorMatches && creator.district ? String(creator.district) : undefined),
  };
}

export interface ExistingHospitalTeam {
  teamId: string;
  teamName: string;
  hospitalName: string;
  activeMembers: number;
}

const isActive = (s: unknown) => {
  const v = String(s || "").trim().toLowerCase();
  return v === "active" || v === "active (joined)";
};

/**
 * Finds a live team for this hospital. Reads the teams collection (small: one per hospital);
 * add an index on hospitalNameKey if it ever grows into thousands.
 */
export async function findExistingHospitalTeam(db: any, mine: HospitalIdentity, excludeTeamId?: string): Promise<ExistingHospitalTeam | null> {
  if (!mine.nameKey && !mine.directoryId) return null;
  const teamsSnap = await db.collection("teams").limit(2000).get();
  const creatorCache = new Map<string, any>();
  for (const docSnap of teamsSnap.docs) {
    if (excludeTeamId && docSnap.id === excludeTeamId) continue;
    const team = docSnap.data() || {};
    // Cheap pre-filter: name or directory id must be able to match.
    const quickName = String(team.hospitalNameKey || "") || hospitalKey(team.hospitalName);
    if (quickName !== mine.nameKey && !(mine.directoryId && team.hospitalDirectoryId === mine.directoryId)) continue;

    let creator: any = undefined;
    const creatorUid = String(team.createdByUid || "");
    if (creatorUid && (!team.hospitalDirectoryId || !team.district)) {
      if (!creatorCache.has(creatorUid)) {
        const u = await db.collection("users").doc(creatorUid).get().catch(() => null);
        creatorCache.set(creatorUid, u && u.exists ? u.data() : null);
      }
      creator = creatorCache.get(creatorUid) || undefined;
    }
    if (!sameHospital(mine, identityFromTeam(team, creator))) continue;

    const membersSnap = await db.collection("team_members").where("hospitalId", "==", docSnap.id).get();
    const activeMembers = membersSnap.docs.filter((d: any) => isActive(d.data()?.status)).length;
    if (activeMembers === 0) continue;

    return {
      teamId: docSnap.id,
      teamName: String(team.teamName || team.hospitalName || "Hospital team"),
      hospitalName: String(team.hospitalName || ""),
      activeMembers,
    };
  }
  return null;
}

/**
 * TEAM-05 (2 Dec 2026, revised after re-audit): hospital reservation docs for the create-team
 * transaction, so two doctors creating at the same moment cannot both make a team.
 * One doc per hospital NAME (and one per directory id). Each doc lists every team reserved under it
 * with that team's district / directory id, and a new team conflicts with an entry exactly when
 * sameHospital() says so — so "City Hospital, Ernakulam" and "City Hospital" (no district) collide,
 * while the same name in two different districts does not. Docs live in hospital_team_locks/{id}
 * (server-only; firestore.rules has no match for it, so clients cannot read or write it).
 */
export function hospitalLockDocIds(mine: HospitalIdentity): string[] {
  const ids: string[] = [];
  if (mine.nameKey) ids.push(`name_${mine.nameKey}`.slice(0, 300));
  if (mine.directoryId) ids.push(`dir_${hospitalKey(mine.directoryId) || "x"}`.slice(0, 300));
  return ids;
}

/** One reserved team inside a hospital_team_locks doc. */
export interface HospitalLockEntry {
  teamId: string;
  nameKey?: string;
  district?: string;
  directoryId?: string;
}

/** The reserved entries in a lock doc that would be the same hospital as `mine`. */
export function conflictingLockEntries(mine: HospitalIdentity, lockData: any): HospitalLockEntry[] {
  const teams = lockData && typeof lockData.teams === "object" && lockData.teams ? lockData.teams : {};
  const out: HospitalLockEntry[] = [];
  for (const [teamId, raw] of Object.entries<any>(teams)) {
    const other: HospitalIdentity = {
      nameKey: String(raw?.nameKey || ""),
      district: raw?.district ? String(raw.district) : undefined,
      directoryId: raw?.directoryId ? String(raw.directoryId) : undefined,
    };
    if (sameHospital(mine, other)) out.push({ teamId, ...other });
  }
  return out;
}
/**
 * TEAM-A07 (16 Dec 2026): records saved before team ids are shared by hospital NAME (the rules let any active
 * member whose hospitalName / hospital / legacyHospitalNames equals that name read them). A second team with
 * the same hospital name — even in another district — would give its doctors that same access. So a second
 * same-name team may be created only once no such old records remain (moved to their team, or quarantined).
 */
export const LEGACY_NAME_COLLECTIONS = ["cases", "handovers", "handoverPatients", "handover_patients", "quick_paste_patients"];

/** Live teams (≥1 active member) whose hospital NAME matches, in ANY district. */
export async function liveSameNameTeams(db: any, nameKey: string, excludeTeamId?: string): Promise<{ teamId: string; hospitalName: string; teamName: string }[]> {
  if (!nameKey) return [];
  const out: { teamId: string; hospitalName: string; teamName: string }[] = [];
  const teamsSnap = await db.collection("teams").limit(2000).get();
  for (const docSnap of teamsSnap.docs) {
    if (excludeTeamId && docSnap.id === excludeTeamId) continue;
    const team = docSnap.data() || {};
    const k = String(team.hospitalNameKey || "") || hospitalKey(team.hospitalName);
    if (k !== nameKey) continue;
    const membersSnap = await db.collection("team_members").where("hospitalId", "==", docSnap.id).get();
    if (!membersSnap.docs.some((d: any) => isActive(d.data()?.status))) continue;
    out.push({ teamId: docSnap.id, hospitalName: String(team.hospitalName || ""), teamName: String(team.teamName || "") });
  }
  return out;
}

/** Page size and safety cap for the full legacy scan. Past the cap the answer is "yes" (fail closed). */
export const LEGACY_SCAN_PAGE = 500;
export const LEGACY_SCAN_MAX_PER_NAME = 100000;

/**
 * True when any old, name-only record (a case without workspaceType, or any record in the old handover
 * collections) carries one of these hospital names. TEAM-A07 (16 Dec 2026, corrected): the WHOLE result set
 * is scanned page by page — a name with many modern (team-id) cases can no longer hide an old one behind a
 * fixed limit. Every name is checked (no cap on names). Fails CLOSED: an error, or a result set larger than
 * the safety cap, counts as "records exist".
 */
export async function legacyNameRecordsExist(db: any, names: string[]): Promise<boolean> {
  const list = [...new Set(names.map((n) => String(n || "").trim()).filter(Boolean))];
  for (const name of list) {
    for (const col of LEGACY_NAME_COLLECTIONS) {
      try {
        let last: any = null;
        let scanned = 0;
        for (;;) {
          let q: any = db.collection(col).where("hospital", "==", name).orderBy("__name__");
          if (last) q = q.startAfter(last);
          const snap = await q.limit(LEGACY_SCAN_PAGE).get();
          if (snap.docs.some((d: any) => col !== "cases" || !(d.data() || {}).workspaceType)) return true;
          scanned += snap.docs.length;
          if (snap.docs.length < LEGACY_SCAN_PAGE) break;
          if (scanned >= LEGACY_SCAN_MAX_PER_NAME) return true;
          last = snap.docs[snap.docs.length - 1];
        }
      } catch {
        return true; // could not check → treat as present (privacy first)
      }
    }
  }
  return false;
}