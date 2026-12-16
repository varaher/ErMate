// Test-only module redirect: the Teams routes get the in-memory database instead of Firebase.
const FAKES = [
  ["/src/lib/firebase-admin.ts", new URL("./fake-firebase-admin.ts", import.meta.url).href],
  ["/src/middleware/auth.ts", new URL("./fake-auth.ts", import.meta.url).href],
];
export async function resolve(specifier, context, nextResolve) {
  const r = await nextResolve(specifier, context);
  for (const [suffix, target] of FAKES) {
    if (r.url.endsWith(suffix) && !String(context.parentURL || "").includes("/test_support/")) {
      return { url: target, shortCircuit: true, format: r.format };
    }
  }
  return r;
}