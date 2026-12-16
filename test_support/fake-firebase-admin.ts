/** Test-only replacement for src/lib/firebase-admin.ts — an in-memory database, no Firebase. */
import { fakeDb } from "./fakeFirestore.ts";
export const FIRESTORE_DATABASE_ID = "test-db";
export const PROJECT_ID = "test-project";
export const db: any = fakeDb;
export const adminAuth: any = {
  async getUser(uid: string) { return { uid, email: uid === "platform" ? "varahgrp@gmail.com" : `${uid}@test.local` }; },
  async verifyIdToken() { throw new Error("not used in tests"); },
};