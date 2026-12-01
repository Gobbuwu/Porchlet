import { expect, test } from "@playwright/test";
import { readData, type Returns } from "../src/lib/workspace-action";

// What a workspace action's call gave back, when it had no error (ADR 0041), with no browser or
// server. postgrest-js answers `data: null, error: null` for a 2xx with an empty body, so null
// must never read as a success for a call that should return rows or a value.

const cases: [Returns, unknown, ReturnType<typeof readData>][] = [
  // An update or delete with .select(): no row back means nothing changed, "not allowed" by default.
  ["rows", [{ id: "x" }], "ok"],
  ["rows", [], "no-rows"],
  ["rows", null, "no-rows"],
  ["rows", undefined, "no-rows"],
  ["rows", {}, "no-rows"],
  ["rows", "x", "no-rows"],
  // An RPC that returns a value: none back is unexpected, answered generally.
  ["value", "6f1c2b9e-3d4a-4e5f-8a7b-1c2d3e4f5a6b", "ok"],
  ["value", { invitation_id: "x", token: "y" }, "ok"],
  ["value", null, "missing"],
  ["value", undefined, "missing"],
  // An insert without .select(): PostgREST sends nothing back; RLS refusals come as 42501 errors.
  ["nothing", null, "ok"],
  ["nothing", [], "ok"],
];

test("a call's data reads as ok, no rows, or missing by what the action expects back", () => {
  for (const [returns, data, want] of cases) {
    expect(readData(returns, data), `${returns} ${JSON.stringify(data)}`).toBe(want);
  }
});
