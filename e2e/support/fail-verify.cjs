// Preloaded (NODE_OPTIONS=--require) into a second copy of the app by e2e/mfa-fail-closed.spec.ts:
// answers Supabase Auth's factor verify call with a 500, as a failing Auth server would, and
// passes every other fetch on. It notes each refused call in the file named by FAULT_LOG.
const { appendFileSync } = process.getBuiltinModule("node:fs");
const real = globalThis.fetch;
globalThis.fetch = async function (input, init) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = (init && init.method) || (typeof input === "object" && input.method) || "GET";
  if (method === "POST" && /\/auth\/v1\/factors\/[^/]+\/verify/.test(url)) {
    if (process.env.FAULT_LOG) appendFileSync(process.env.FAULT_LOG, "verify\n");
    return new Response(JSON.stringify({ code: 500, error_code: "unexpected_failure", msg: "injected by the test" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }
  return real.call(this, input, init);
};
