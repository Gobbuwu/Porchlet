import { authForms } from "@/app/(auth)/forms";
import { answerUrl } from "@/lib/form-answer";

// Where a Server Action sends the browser once it has ended the session (ADR 0069). Next.js keeps the
// pages it has shown in the document, and an ordinary redirect stays in that document, so a signed-in
// page would still be in it after log-out (ASVS 5.0.0 14.3.1; measured). A route handler's answer isn't
// a page, so the browser loads what comes next as a new document. Only the two fixed targets below.
export function GET(request: Request): Response {
  // Next.js first asks for the target itself, and would follow the redirect and show its page here.
  // An answer that isn't a page makes it send the browser instead. Only a browser loading a page asks
  // for HTML; Sec-Fetch-Dest would say so too, but older Safari and plain http leave it out.
  if (!request.headers.get("accept")?.includes("text/html")) return new Response(null, { status: 204 });
  const deleted = new URL(request.url).searchParams.has("account-deleted");
  // The login page doesn't show the log-out form, so its answer, keyed to that form, shows at the top.
  const target = deleted
    ? answerUrl("/", { notice: "account-deleted" })
    : answerUrl("/login", { notice: "signed-out" }, authForms.logOut);
  return new Response(null, { status: 303, headers: { Location: target, "Cache-Control": "no-store" } });
}
