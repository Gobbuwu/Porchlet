"use client";

import Link from "next/link";
import { useEffect } from "react";

// What a page shows when it threw: fixed words, a retry and a way out. The error itself stays in the
// server's log; Next passes the browser only a digest, which an operator can look up there.
// Used by app/error.tsx and app/global-error.tsx, which replace Next's own error page: that one has
// no title and no link, and the CSP blocks its inline style (issue #265).
export function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  // An effect, not a <title>: the page's own title may already be in the head, and the first one wins.
  useEffect(() => {
    document.title = "Something went wrong · Porchlet";
  }, []);
  const digest = (error as { digest?: unknown } | null)?.digest;
  return (
    <main className="narrow">
      <h1>Something went wrong</h1>
      <p role="alert">This page could not be loaded. Try again in a moment.</p>
      <button type="button" className="primary" onClick={() => retry()}>
        Try again
      </button>
      <p>
        <Link href="/">Go to the home page</Link>
      </p>
      {typeof digest === "string" ? <p>If it keeps happening, send this code to the person who runs this site: {digest}</p> : null}
    </main>
  );
}
