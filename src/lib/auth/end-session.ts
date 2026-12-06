import { cookies, headers } from "next/headers";
import { writePasswordChangeFlag } from "@/lib/auth/password-change-flag";
import { isHttps } from "@/lib/http";
import { newInviteCookieName } from "@/lib/invites";
import { hardenCookie } from "@/lib/supabase/config";
import type { createClient } from "@/lib/supabase/server";

// Ends this browser's session and its password-change flag. "local" leaves the user's other
// devices signed in. auth-js removes the session cookies before it asks Supabase to revoke the
// refresh token, so the browser is signed out even when that call fails (measured with Supabase
// Auth stopped: a 500 after about a minute, and no session cookie left; ADR 0021). Used by the
// log-out, by a session Supabase no longer knows, and by a deleted account (ADR 0052).
export async function endSession(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) console.warn(`auth logout failed: status=${error.status} code=${error.code}`);
  writePasswordChangeFlag(await cookies(), isHttps(await headers()), null);
  // The owner's new invite link (shown for 5 minutes) goes with the session.
  const secure = isHttps(await headers());
  (await cookies()).set(newInviteCookieName(secure), "", { ...hardenCookie({}, secure), sameSite: "strict", maxAge: 0 });
}
