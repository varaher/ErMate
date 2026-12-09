// Discuss / Rounds safety (9 Dec 2026): Rule 1 (Claude Sonnet only), update-tag parsing, apply allow-list, de-identification.
import fs from "fs"; import assert from "assert";
import { extractUpdateTag, sanitizeChatUpdate } from "./src/utils/chatUpdateGuard.ts";
import { executeCaseDiscussionWithFailover, executeRoundsDebriefWithFailover } from "./server/aiProviderFailover.ts";
let fails = 0; let chain: Promise<void> = Promise.resolve(); // sequential: some tests swap global fetch
const test = (n: string, f: () => any) => { chain = chain.then(async () => { try { await f(); console.log("  ✓", n); } catch (e: any) { fails++; console.log("  ✗ [FAIL]", n, "-", e.message); } }); };
const serverFile = fs.readdirSync(".").find(x => /^serv.r\.ts$/.test(x))!;
const server = fs.readFileSync(serverFile, "utf8");
const failover = fs.readFileSync("server/aiProviderFailover.ts", "utf8");

// ---- Rule 1 -------------------------------------------------------------------------------
test("failover file has no OpenAI / GPT / Gemini call", () => assert.ok(!/openai|gpt-|gemini/i.test(failover.replace(/\/\*[\s\S]*?\*\//g, ""))));
test("server no longer labels a Discuss/Rounds answer as gpt-4o", () => assert.ok(!/provider === "openai" \? "gpt-4o"/.test(server)));
test("Rule 1 at runtime: Claude down -> NO call to any other provider, honest failure", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key"; process.env.OPENAI_API_KEY = "other-key";
  const urls: string[] = []; const real = globalThis.fetch;
  (globalThis as any).fetch = async (u: any) => { urls.push(String(u)); return new Response("boom", { status: 500 }); };
  try {
    const d = await executeCaseDiscussionWithFailover("hello", "sys");
    const r = await executeRoundsDebriefWithFailover("hello", "sys");
    assert.equal(d.success, false); assert.equal(r.success, false);
    assert.ok(urls.length > 0 && urls.every(u => u.startsWith("https://api.anthropic.com/")), "calls: " + urls.join(","));
  } finally { (globalThis as any).fetch = real; }
});
test("system instruction (case record) is de-identified before it leaves the server", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  const fakeMail = ["someone", "example.org"].join("@");
  const fakePhone = ["98765", "43210"].join("");
  let body: any = null; const real = globalThis.fetch;
  (globalThis as any).fetch = async (_u: any, init: any) => { body = JSON.parse(init.body); return new Response(JSON.stringify({ content: [{ text: "A reasonable reply here." }] }), { status: 200 }); };
  try {
    const r = await executeCaseDiscussionWithFailover("question", `Record: contact ${fakeMail} phone ${fakePhone} BP 120/80`);
    assert.equal(r.success, true); assert.equal(r.provider, "anthropic");
    assert.ok(!body.system.includes(fakeMail) && !body.system.includes(fakePhone), body.system);
    assert.ok(/120\/80/.test(body.system), "clinical values must survive");
  } finally { (globalThis as any).fetch = real; }
});

// ---- [UPDATE] tag ---------------------------------------------------------------------------
test("simple tag parses and is removed from text", () => {
  const r = extractUpdateTag('Done.\n[UPDATE: {"provisionalPrimaryDiagnosis": "UGIB"}]');
  assert.deepEqual(r.update, { provisionalPrimaryDiagnosis: "UGIB" }); assert.equal(r.clean, "Done.");
});
test("ARRAY values parse (the handover example that used to fail)", () => {
  const r = extractUpdateTag('Ok [UPDATE: {"toBeDone": ["Cystoscopy", "Monitor HR + Temp"], "diagnosis": "Right Hydronephrosis"}] bye');
  assert.deepEqual(r.update, { toBeDone: ["Cystoscopy", "Monitor HR + Temp"], diagnosis: "Right Hydronephrosis" });
  assert.ok(!r.clean.includes("UPDATE"));
});
test("value containing ] and { } inside a string still parses", () => {
  const r = extractUpdateTag('[UPDATE: {"alertRow": "K 2.9 [low] {repeat}"}]');
  assert.deepEqual(r.update, { alertRow: "K 2.9 [low] {repeat}" });
});
test("broken JSON: tag removed from view, no update", () => {
  const r = extractUpdateTag('Hi [UPDATE: {"a": }] there'); assert.equal(r.update, null); assert.ok(!r.clean.includes("UPDATE"));
});
test("no tag / unterminated tag: text untouched", () => {
  assert.equal(extractUpdateTag("plain").clean, "plain");
  const u = 'x [UPDATE: {"a": "b"'; assert.equal(extractUpdateTag(u).clean, u);
});

// ---- Apply allow-list ----------------------------------------------------------------------
test("unknown / ownership fields are dropped", () => {
  const r = sanitizeChatUpdate("case", { provisionalPrimaryDiagnosis: "ACS", uid: "x", teamId: "t", status: "Discharged", logbookConfirmedBy: { a: true }, vitals: "oops" });
  assert.deepEqual(r, { provisionalPrimaryDiagnosis: "ACS" });
});
test("wrong types are dropped (string where array expected, object where string expected)", () => {
  assert.equal(sanitizeChatUpdate("handover", { toBeDone: "not an array", diagnosis: { x: 1 } }), null);
  assert.deepEqual(sanitizeChatUpdate("handover", { toBeDone: ["a", 5, "", "b"] }), { toBeDone: ["a", "b"] });
});
test("limits: long strings truncated, long arrays capped", () => {
  const r: any = sanitizeChatUpdate("handover", { story: "x".repeat(9000), done: Array.from({ length: 80 }, (_, i) => "i" + i) });
  assert.equal(r.story.length, 4000); assert.equal(r.done.length, 30);
});
test("nested cause of death keeps only its four text fields", () => {
  const r = sanitizeChatUpdate("mortality_audit", { causeOfDeath: { immediate: "Cardiac arrest", evil: "x" } });
  assert.deepEqual(r, { causeOfDeath: { immediate: "Cardiac arrest" } });
});
test("ICU / OPD / unknown contexts never get an update", () => {
  for (const c of ["icu", "opd", "chat", "ward", "reference", "__proto__"]) assert.equal(sanitizeChatUpdate(c, { diagnosis: "x" }), null);
});
test("client hook uses the guard before writing", () => assert.ok(/sanitizeChatUpdate\(String\(context\.type\)/.test(fs.readFileSync("src/hooks/useBoundChat.ts", "utf8"))));
test("server filters the suggestion with the same guard", () => assert.ok(server.includes("sanitizeChatUpdate(effectiveContextType")));

// ---- Bed-only -------------------------------------------------------------------------------
test("Discuss and Rounds prompts no longer carry a patient-name line", () => {
  assert.ok(!/Patient Name: \$\{deidentifyText/.test(server));
  assert.ok(!/- Name: \$\{safeName\}/.test(server));
});

chain.then(() => { console.log(fails ? `\n${fails} FAILED` : "\nAll thinking-mode safety checks passed."); process.exit(fails ? 1 : 0); });