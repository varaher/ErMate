/**
 * Recursively cleans objects before saving to Firestore.
 * Strips any properties whose value is `undefined` so that Firestore
 * `setDoc`, `addDoc`, or `updateDoc` calls do not throw:
 * "Function setDoc() called with invalid data. Unsupported field value: undefined"
 */
export function sanitizeForFirestore<T>(data: T, visited = new WeakSet()): T {
  if (data === undefined) {
    return null as unknown as T;
  }
  if (data === null || typeof data !== "object") {
    return data;
  }
  if (data instanceof Date) {
    return data as unknown as T;
  }
  if (visited.has(data)) {
    // Avoid circular reference infinite loop
    return null as unknown as T;
  }
  // `visited` tracks only the current ancestor chain (true cycles). An object that is
  // merely referenced twice (a shared, non-circular reference) must be saved in full
  // both times, never replaced with null.
  visited.add(data);
  try {
    if (Array.isArray(data)) {
      return data.map((item) => sanitizeForFirestore(item, visited)) as unknown as T;
    }

    const cleanObj: Record<string, any> = {};
    for (const [key, val] of Object.entries(data as Record<string, any>)) {
      if (val !== undefined) {
        cleanObj[key] = sanitizeForFirestore(val, visited);
      }
    }
    // ErMate keeps no patient name or UHID (bed number only): blank them on every write of a case.
    const p = cleanObj.patient;
    if (p && typeof p === "object" && !Array.isArray(p)) {
      if ("name" in p) p.name = "";
      if ("uhid" in p) p.uhid = "";
    }
    return cleanObj as T;
  } finally {
    visited.delete(data);
  }
}