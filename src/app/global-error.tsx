"use client";

import { ErrorPage } from "@/components/error-page";
import "./globals.css";

// For an error in the root layout itself, which error.tsx can't catch: it brings its own document.
export default function GlobalError(props: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body>
        <ErrorPage {...props} />
      </body>
    </html>
  );
}
