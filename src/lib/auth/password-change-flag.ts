import { hardenCookie } from "@/lib/supabase/config";

// The password-change flag: a cookie set at login when the password the user signed in with is
// common or breached (ADR 0021), and on every session a reset link starts (ADR 0023). It holds
// that session's id; while it matches the signed-in session, the proxy sends app pages to /reset.
// A password change or logout removes it.
// It holds no secret: removing it by hand only skips the prompt for the user's own account.
// Every read, write and comparison of the flag goes through this module.
const PASSWORD_CHANGE_COOKIE = "porchlet-password-change";

// The part of a cookie store the flag needs: Next's `cookies()` store and the proxy's
// `request.cookies` both fit `FlagReader`; only `cookies()` fits `FlagWriter`.
export type FlagReader = { get(name: string): { value: string } | undefined };
export type FlagWriter = FlagReader & {
  set(name: string, value: string, options: ReturnType<typeof hardenCookie> & { maxAge: number }): unknown;
};

function cookieName(secure: boolean): string {
  return secure ? `__Host-${PASSWORD_CHANGE_COOKIE}` : PASSWORD_CHANGE_COOKIE;
}

// The flag lives as long as the session cookies (@supabase/ssr's 400 days), so closing the browser
// doesn't drop it, and is cleared with the same attributes, which a __Host- cookie needs.
const FLAG_MAX_AGE = 400 * 24 * 60 * 60;

// Sets the flag to the flagged session's id, or clears it when `sessionId` is null (ADR 0021). The
// proxy acts on it only while that session is the signed-in one, so it can't follow a later sign-in.
export function writePasswordChangeFlag(store: FlagWriter, secure: boolean, sessionId: string | null): void {
  store.set(cookieName(secure), sessionId ?? "", {
    ...hardenCookie({}, secure),
    maxAge: sessionId ? FLAG_MAX_AGE : 0,
  });
}

// The flag's value (the flagged session's id), or undefined when it is not set.
export function readPasswordChangeFlag(store: FlagReader, secure: boolean): string | undefined {
  return store.get(cookieName(secure))?.value;
}

// True while the flag holds the signed-in session's id: a flag left from an earlier session counts
// for nothing.
export function flagMatchesSession(flag: string | undefined, sessionId: unknown): boolean {
  return !!flag && !!sessionId && flag === sessionId;
}
