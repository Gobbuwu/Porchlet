// Content-Security-Policy with a fresh nonce for every page request (ASVS 5.0.0 3.4.3 and
// 3.4.6, design doc threat model row 16, ADR 0014). Next.js reads the nonce from this header
// and puts it on its own scripts and styles.

// The policy of a file download (ADR 0036 decision 4): the response is someone's uploaded bytes,
// which must never run as a document in Porchlet's origin, so it gets a unique origin (sandbox)
// and may load nothing. The proxy sends it on every /files/ response, so the route's own header and
// the proxy's agree (ADR 0036 F6).
export const DOWNLOAD_CSP = "sandbox; default-src 'none'; frame-ancestors 'none'";

/** True for the download route's paths (src/app/files/[id]/route.ts). */
export const isDownloadPath = (path: string) => path.startsWith("/files/");

export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16)); // 128 bits
  return btoa(String.fromCharCode(...bytes));
}

export function contentSecurityPolicy(nonce: string, opts: { dev: boolean; https: boolean }): string {
  const directives = [
    "default-src 'self'",
    // 'strict-dynamic' lets the nonce'd Next.js runtime load its own chunks. React needs eval
    // only in development (Next.js CSP guide).
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${opts.dev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' ${opts.dev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' blob: data:",
    "font-src 'self'",
    // The browser never calls Supabase directly: auth runs in Server Actions (ADR 0014).
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  // Only over HTTPS: on plain-HTTP local runs it would send asset requests to https://.
  if (opts.https) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}
