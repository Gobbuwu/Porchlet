"use client";

import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

// The door that opens after a log in and closes after a log out (spec #299 D22, ADR 0075 decision 6).
// For the opening, the server has already answered when the address changes, so it can't open for a refused login,
// and the next page is loading behind it.
const SIGNING_IN = ["/login", "/mfa"];
const SIGNED_IN = /^\/(w|settings|invite|reset)(\/|$)/;
const PLAYED = "porchlet-door";
const HALF_A_DAY = 12 * 60 * 60 * 1000;
const MILLISECONDS = { long: 1200, short: 500 };

type Length = keyof typeof MILLISECONDS;

// The full opening plays once in 12 hours per browser. Without storage it plays short.
function openLength(): Length {
  try {
    if (Date.now() - Number(localStorage.getItem(PLAYED)) < HALF_A_DAY) return "short";
    localStorage.setItem(PLAYED, String(Date.now()));
    return "long";
  } catch {
    return "short";
  }
}

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// Calls `end` when the door has had its time, or at once on a key press or click.
function untilDone(length: Length, end: () => void) {
  const timer = setTimeout(end, MILLISECONDS[length]);
  addEventListener("keydown", end);
  addEventListener("click", end);
  return () => {
    clearTimeout(timer);
    removeEventListener("keydown", end);
    removeEventListener("click", end);
  };
}

function Picture() {
  return (
    <div className="doorway-picture">
      <div className="doorway-hall" />
      <div className="doorway-leaf" />
    </div>
  );
}

export function Doorway() {
  const pathname = usePathname();
  const before = useRef(pathname);
  // Someone already in who is asked for a code again, such as to change their password, isn't logging in.
  const steppingUp = useRef(false);
  const [shown, setShown] = useState<{ length: Length; key: number } | null>(null);
  useLayoutEffect(() => {
    const from = before.current;
    before.current = pathname;
    if (pathname === "/mfa") steppingUp.current = SIGNED_IN.test(from);
    if (from === "/mfa" && steppingUp.current) return;
    if (!SIGNING_IN.includes(from) || !SIGNED_IN.test(pathname) || reducedMotion()) return;
    // It must be on screen before the page it covers is painted.
    setShown({ length: openLength(), key: performance.now() });
  }, [pathname]);
  useEffect(() => (shown ? untilDone(shown.length, () => setShown(null)) : undefined), [shown]);
  return shown ? (
    <div key={shown.key} className="doorway" data-door="open" data-length={shown.length} aria-hidden="true">
      <Picture />
    </div>
  ) : null;
}

// Logging out loads a new document (ADR 0069), so the closing door is part of the login page the
// server sends: it is there from the first paint.
export function ClosingDoor() {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(true);
  useEffect(() => {
    if (!reducedMotion()) ref.current?.setAttribute("data-door", "close");
    return untilDone("short", () => setShown(false));
  }, []);
  return shown ? (
    <div ref={ref} className="doorway closing" data-length="short" aria-hidden="true">
      <Picture />
    </div>
  ) : null;
}
