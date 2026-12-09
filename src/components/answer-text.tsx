import Link from "next/link";
import { MESSAGES, type MessageCode } from "@/lib/auth/messages";

// The text of a form answer. Three answers carry a link, which is some of their words:
// - "mfa-required" (ADR 0050 decision 3) sends an owner to /settings to turn two-factor sign-in on;
// - "password-needs-code" sends a password session of a user with a factor to /mfa, then back to /reset.
// - "setup-not-complete" (M5 #190) points a visitor on an instance whose setup isn't done to /setup.
// The text stays one of the fixed texts in MESSAGES (src/lib/form-answer.ts), only split around the
// words, so it reads the same to a screen reader and in tests.
const LINKS: Partial<Record<MessageCode, { words: string; href: string }>> = {
  "mfa-required": { words: "Settings", href: "/settings" },
  "setup-not-complete": { words: "/setup", href: "/setup" },
  "password-needs-code": { words: "Enter a code from your authenticator app", href: "/mfa?next=%2Freset" },
};

export function AnswerText({ text }: { text: string }) {
  for (const [code, link] of Object.entries(LINKS)) {
    if (text !== MESSAGES[code as MessageCode] || !link) continue;
    const at = text.indexOf(link.words);
    return (
      <>
        {text.slice(0, at)}
        <Link href={link.href}>{link.words}</Link>
        {text.slice(at + link.words.length)}
      </>
    );
  }
  return text;
}
