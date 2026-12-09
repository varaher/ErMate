// Guards the 9 Dec 2026 Cloud Run crash: a server-loaded file imported "./ageLabel" without ".ts".
import { execFileSync } from "child_process"; import fs from "fs"; import path from "path";
let bad = 0;
for (const f of fs.readdirSync("server/routes").filter(x => x.endsWith(".ts"))) {
  const code = `import(${JSON.stringify(path.resolve("server/routes", f))}).then(()=>process.exit(0)).catch(e=>{console.error(e.code+" "+e.message.slice(0,160));process.exit(1)})`;
  try { execFileSync("node", ["--input-type=module", "-e", code], { stdio: "pipe", timeout: 60000 }); console.log("  ✓ loads under plain node:", f); }
  catch (e: any) { bad++; console.log("  ✗ [FAIL]", f, String(e.stderr || e.message).slice(0, 200)); }
}
process.exit(bad ? 1 : 0);