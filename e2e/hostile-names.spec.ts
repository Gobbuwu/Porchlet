import { fileRows, openProject, PROJECT_URL, secretKey } from "./support/files";
import { supabaseEnv } from "./support/users";
import { expect, test } from "./support/test";
import { createProject, createWorkspace, logInAsAdmin, rpc, uniqueName } from "./support/workspaces";

// Issue #64, spec #48 D4 and D10, US5, threat T9. A characterization test (docs/process.md, "Tests
// for behaviour that exists"): the behaviour is already built (#60, ADR 0036 decision 4, ADR 0039),
// so these pass on main and are not locked. Browsers percent-encode quotes, CR and LF in a
// multipart file name, so a hostile name can't be sent through the form; the names are seeded the
// way a caller of the database API could send them: add_file with the member's session, then the
// bytes with the secret key, then finish_upload.
// Each name is either refused by the text rule (nothing stored) or saved, and then downloaded with
// exactly the Content-Disposition worked out here from RFC 6266 and RFC 8187 (written out again, not
// imported from src/, so a bug in the app's helper can't cancel itself out).

function expectedDisposition(name: string): string {
  // One "_" per UTF-16 code unit that is not printable ASCII (an emoji outside the BMP gives two).
  const fallback = name.split("").map((c) => (/[\x20-\x7E]/.test(c) && c !== '"' && c !== "\\" ? c : "_")).join("");
  const attrChar = /[A-Za-z0-9!#$&+\-.^_`|~]/;
  const encoded = [...name]
    .map((c) => (attrChar.test(c) ? c : [...Buffer.from(c, "utf8")].map((b) => "%" + b.toString(16).toUpperCase().padStart(2, "0")).join("")))
    .join("");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

const SAVED = [
  'say "hi".txt', // quotes
  "back\\slash.txt", // backslash
  "it's (a) *star*.txt", // characters RFC 8187 must percent-encode
  "résumé 履歴書.txt", // non-ASCII
  "emoji \u{1F469}‍\u{1F4BB}.txt", // joiner sequence
  "100% done; really.txt", // percent and semicolon
];
const REFUSED = [
  "line\r\nbreak.txt", // CR LF
  "invoice\u202efdp.exe", // right-to-left override
  "para sep.txt", // paragraph separator
  "tab\there.txt", // control
  "ㅤhidden-start.txt", // invisible at the start
];

test.describe("hostile file names", () => {
  let projectId = "";
  test.beforeEach(async ({ page }) => {
    await logInAsAdmin(page);
    const wid = await createWorkspace(page, uniqueName("Hostile"));
    await createProject(page, "Names");
    const path = await openProject(page, wid, "Names");
    projectId = path.match(PROJECT_URL)?.[1] ?? path.split("/").pop()!;
  });

  for (const name of SAVED) {
    test(`saved and downloaded under its exact name: ${JSON.stringify(name)}`, async ({ page, context }) => {
      const body = Buffer.from("x\n");
      const add = await rpc(context, "add_file", { p_project_id: projectId, p_name: name, p_size_bytes: body.length, p_content_type: "text/plain" });
      expect(add.status, await add.clone().text()).toBe(200);
      const [{ file_id, object_path }] = (await add.json()) as { file_id: string; object_path: string }[];
      const { url } = supabaseEnv();
      const put = await fetch(`${url}/storage/v1/object/deliverables/${object_path}`, {
        method: "POST",
        headers: { apikey: secretKey(), authorization: `Bearer ${secretKey()}`, "content-type": "text/plain" },
        body: new Blob([body], { type: "text/plain" }),
      });
      expect(put.status, await put.text()).toBe(200);
      const fin = await rpc(context, "finish_upload", { p_file_id: file_id });
      expect(fin.status, await fin.clone().text()).toBeLessThan(300);

      expect((await fileRows(context, projectId)).map((r) => r.name)).toEqual([name]);
      const res = await page.request.get(`/files/${file_id}`);
      expect(res.status()).toBe(200);
      const h = res.headers();
      expect(h["content-disposition"]).toBe(expectedDisposition(name));
      expect(h["x-content-type-options"]).toBe("nosniff");
      expect(h["cache-control"]).toBe("no-store");
      expect(h["content-type"]).toBe("text/plain");
      expect((await res.body()).equals(body)).toBe(true);
    });
  }

  for (const name of REFUSED) {
    test(`refused by the text rule, nothing stored: ${JSON.stringify(name)}`, async ({ context }) => {
      const add = await rpc(context, "add_file", { p_project_id: projectId, p_name: name, p_size_bytes: 2, p_content_type: "text/plain" });
      expect(add.status).toBe(400);
      expect(await add.text()).toContain("files_name_text");
      expect(await fileRows(context, projectId)).toEqual([]);
    });
  }
});
