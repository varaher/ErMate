import fs from "fs";
const b = fs.readFileSync("src/components/TeamRosterBoard.tsx", "utf8");
const f = fs.readFileSync("src/firebase.ts", "utf8");
let fails = 0;
const t = (n: string, c: boolean) => { console.log(`${c ? "PASS" : "FAIL"}: ${n}`); if (!c) fails++; };
t("New link button shows for admins without needing an existing link", !/isUserTeamAdmin && generatedLink && \(/.test(b) && (b.match(/\{isUserTeamAdmin && \(/g) || []).length >= 2);
t("starter link is made once, admins only", /inviteAutoTriedRef/.test(b) && /isUserTeamAdmin && inviteStatus === "idle" && !inviteAutoTriedRef\.current/.test(b));
t("revoke does not silently re-create", /disabled=\{!generatedLink\}/.test(b));
// D3 (15 Dec 2026): team link works until New link / Revoke; personal one-email links are valid 7 days.
t("team link text says it works until new link / revoke", /Works until you make a new link or revoke it/.test(b) && !/valid 6 hours|6-Hour|expires in 6 hours/i.test(b));
t("personal link text says 7 days", /valid 7 days, works only for their email/.test(b));
t("stay signed in persistence is set", /setPersistence\(auth, indexedDBLocalPersistence\)/.test(f) && /browserLocalPersistence/.test(f));
process.exit(fails ? 1 : 0);