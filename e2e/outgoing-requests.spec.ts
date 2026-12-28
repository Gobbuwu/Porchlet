import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@e2e/support/test";

// Issue #270 (ASVS 5.0.0 15.3.2): the server's own requests don't follow redirects, which could lead
// them, with a key or a visitor's token, to another host. Read from the source, so that a request
// added later is held to it.
const files = readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => ({ file: join("src", f), code: readFileSync(join("src", f), "utf8").replace(/^\s*(\/\/|\*).*$/gm, "") }));

/** The text of each call of `name` in the code, from its opening to its closing bracket. */
function calls(code: string, name: RegExp): string[] {
  return [...code.matchAll(name)].map((m) => {
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < code.length; i++) {
      if (code[i] === "(") depth++;
      if (code[i] === ")" && --depth === 0) return code.slice(m.index, i + 1);
    }
    return code.slice(m.index);
  });
}

test("no request the server makes follows a redirect", () => {
  const following = files.flatMap(({ file, code }) => [
    ...calls(code, /\bfetch(Impl)?\(/g).filter((c) => !/redirect: "(error|manual)"/.test(c)).map(() => `${file}: say redirect: "error" in this fetch`),
    ...calls(code, /\bcreate(Server|Supabase)?Client\(url, /g).filter((c) => !/\bfetch: /.test(c)).map(() => `${file}: give this client global.fetch (supabaseFetch)`),
  ]);
  expect(following).toEqual([]);
});
