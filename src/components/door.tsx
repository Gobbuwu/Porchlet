"use client";

import { type ReactNode, useLayoutEffect, useRef } from "react";

// The door under the lamp, behind /, /login and the two-factor step (spec #299 D1, ADR 0073). The
// picture is a CSS background, so a screen loads only its own size of it and no script is needed.
export function Door({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // Next.js keeps a left page alive but hidden; only the door on screen is marked as the shut one.
  useLayoutEffect(() => {
    const door = ref.current;
    door?.setAttribute("data-door", "shut");
    return () => door?.removeAttribute("data-door");
  }, []);
  return (
    <div ref={ref} className="door" data-door="shut">
      <div className="door-leaf-box" aria-hidden="true">
        <div className="door-picture">
          <div className="door-leaf" />
        </div>
      </div>
      <p className="mark">Porchlet</p>
      <main>{children}</main>
    </div>
  );
}
