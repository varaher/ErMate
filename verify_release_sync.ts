import * as fs from "node:fs";
let n = 0;
const t = (name: string, ok: boolean) => { n++; console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) process.exitCode = 1; };
const app = fs.readFileSync("src/App.tsx", "utf8");
const rules = fs.readFileSync("firestore.rules", "utf8");

t("release notes are remembered on the account (users/{uid}.lastSeenRelease)", /lastSeenRelease: APP_VERSION/.test(app) && /snap\.data\(\)\?\.lastSeenRelease/.test(app));
t("account memory is read before the popup decision", app.indexOf("getDoc(doc(db, \"users\", uid))") < app.indexOf("setShowUpdatesModal(true);\n      localStorage.setItem(seenKey"));
t("popup skipped when the account saw this version or a newer one", /!isHigherVersion\(APP_VERSION, accountSeen\)/.test(app));
t("a device that is behind never writes an older version over a newer one", /readOk && !seenOnAccount/.test(app));
t("offline falls back to the device memory (no crash, no blocked login)", /catch \{ \/\* offline/.test(app));
t("update card waits 45 s on a cold start so the quiet auto-update can apply first", /COLD_START_QUIET_MS = 45000/.test(app) && /raiseUpdateBanner\(serverVersion\)/.test(app) && /raiseUpdateBanner\(remoteVer\)/.test(app));
t("a forced update is never delayed", /forceNow = force/.test(app) && /if \(forceNow \|\| wait <= 0\)/.test(app));
t("the delayed card re-checks the version and the dismissal before showing", /isHigherVersion\(latestRemote, APP_VERSION\) && sessionStorage\.getItem\("ermate_dismissed_update_version"\) !== latestRemote/.test(app));
t("no direct setAppUpdateBanner(true) left in the version checks", (app.match(/setAppUpdateBanner\(true\)/g) || []).length === 2); // the two inside raiseUpdateBanner
t("rules allow lastSeenRelease only as a short string", /lastSeenRelease is string && incoming\(\)\.lastSeenRelease\.size\(\) <= 20/.test(rules));
t("rules still block role / credits / tier changes", /incoming\(\)\.aiCredits == existing\(\)\.get\('aiCredits', null\)/.test(rules));
console.log(`\n${n} release-sync checks run.`);