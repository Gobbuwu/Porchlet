import type { ReactNode } from "react";

// The door under the lamp, behind /, /login and the two-factor step (spec #299 D1, ADR 0073). The
// picture is a CSS background, so a screen loads only its own size of it and no script is needed.
export function Door({ children }: { children: ReactNode }) {
  return (
    <div className="door">
      <p className="mark">Porchlet</p>
      <main>{children}</main>
    </div>
  );
}
