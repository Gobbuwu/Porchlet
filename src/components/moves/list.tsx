"use client";

import { type ReactNode, useLayoutEffect, useRef } from "react";

// A new item glows once, a removed one fades, and the rest close the gap (spec #299 D22). After a
// form's answer Next.js draws the page afresh, so what was listed is remembered here, by list, in
// the open tab only.
type Seen = { copy: HTMLElement; left: number; top: number; width: number };
const listed = new Map<string, Map<string, Seen>>();

export function List({ id, label, className, children }: { id: string; label: string; className: string; children: ReactNode }) {
  const ref = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const list = ref.current!;
    const before = listed.get(id);
    const now = new Map<string, Seen>();
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const item of list.querySelectorAll<HTMLElement>(":scope > li[data-id]")) {
      const at = { copy: item.cloneNode(true) as HTMLElement, left: item.offsetLeft, top: item.offsetTop, width: item.offsetWidth };
      now.set(item.dataset.id!, at);
      const old = before?.get(item.dataset.id!);
      if (!before || still) continue;
      if (!old) item.classList.add("glow");
      else if (old.left !== at.left || old.top !== at.top) {
        item.animate([{ transform: `translate(${old.left - at.left}px, ${old.top - at.top}px)` }, { transform: "none" }], 300);
      }
    }
    for (const [key, old] of before ?? []) {
      if (now.has(key) || still) continue;
      // A picture of the item that is gone, out of the way of the pointer and of screen readers.
      const ghost = old.copy;
      ghost.classList.remove("glow");
      ghost.classList.add("fade-out");
      ghost.removeAttribute("data-id");
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      Object.assign(ghost.style, { left: `${old.left}px`, top: `${old.top}px`, width: `${old.width}px` });
      ghost.addEventListener("animationend", () => ghost.remove(), { once: true });
      list.append(ghost);
    }
    listed.set(id, now);
  });
  return (
    <ul ref={ref} aria-label={label} className={`moving ${className}`}>
      {children}
    </ul>
  );
}
