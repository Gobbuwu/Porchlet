import type { Metadata } from "next";
import { connection } from "next/server";
import { Doorway } from "@/components/moves/doorway";
import { NavFrame } from "@/components/moves/nav-frame";
import "./globals.css";
import "@/components/moves/moves.css";

const description = "A self-hosted client portal for freelancers";

// Shared links show these and opengraph-image.jpg. No page overrides them, so a link to a signed-in
// page never names a workspace or project (spec #299 D19).
export const metadata: Metadata = {
  // A preview picture's address must be absolute; without SITE_URL Next.js would guess localhost.
  metadataBase: URL.canParse(process.env.SITE_URL ?? "") ? new URL(process.env.SITE_URL!) : undefined,
  title: "Porchlet",
  description,
  openGraph: { type: "website", siteName: "Porchlet", title: "Porchlet", description },
};

// Every page renders per request so Next.js can put the proxy's CSP nonce on its scripts.
// A prerendered shell has no nonce, and its scripts would be blocked (measured: 0 of 14
// scripts carried a nonce with Cache Components' static shell). `instant = false` allows the
// whole route to wait for the request; see ADR 0014.
export const instant = false;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  await connection();
  return (
    <html lang="en">
      <body>
        <NavFrame>{children}</NavFrame>
        <Doorway />
      </body>
    </html>
  );
}
