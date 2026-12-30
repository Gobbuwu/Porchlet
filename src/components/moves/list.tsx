"use client";

import { type ReactNode, useLayoutEffect, useRef } from "react";

// A new item glows once, a removed one fades, and the rest close the gap (spec #299 D22). After a
// form's answer Next.js draws the page afresh, so what was listed is remembered here, by list, in
// the open tab only.
// The element itself, copied only if it has to be shown again: a copy of an item copies its picture,
// which a browser may then ask for again.
type Seen = { item: HTMLElement; left: number; top: number; width: number };
const listed = new Map<string, Map<string, Seen>>();

function measure(list: HTMLElement) {
  return new Map<string, Seen>(
    [...list.querySelectorAll<HTMLElement>(":scope > li[data-id]")].map((item) => [
      item.dataset.id!,
      { item, left: item.offsetLeft, top: item.offsetTop, width: item.offsetWidth },
    ]),
  );
}

/** Stands where a list is left out for being empty, so its next item is known to be new. */
export function NoList({ id }: { id: string }) {
  useLayoutEffect(() => {
    listed.set(id, new Map());
  });
  return null;
}

export function List({ id, label, className, children }: { id: string; label: string; className: string; children: ReactNode }) {
  const ref = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const list = ref.current!;
    const before = listed.get(id);
    const now = new Map<string, Seen>();
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const [key, at] of measure(list)) {
      const item = list.querySelector<HTMLElement>(`:scope > li[data-id="${CSS.escape(key)}"]`)!;
      now.set(key, at);
      const old = before?.get(key);
      if (!before || still) continue;
      if (!old) {
        item.classList.add("glow");
        // Left on, it would play again each time a kept page is shown again.
        item.addEventListener("animationend", () => item.classList.remove("glow"), { once: true });
      }
      else if (old.left !== at.left || old.top !== at.top) {
        item.animate([{ transform: `translate(${old.left - at.left}px, ${old.top - at.top}px)` }, { transform: "none" }], 300);
      }
    }
    for (const [key, old] of before ?? []) {
      if (now.has(key) || still) continue;
      // A picture of the item that is gone, out of the way of the pointer and of screen readers.
      const ghost = old.item.cloneNode(true) as HTMLElement;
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
    // A window resized or an opened form moves items without a render, so look again as a form is sent.
    const again = () => listed.set(id, measure(list));
    document.addEventListener("submit", again, true);
    return () => document.removeEventListener("submit", again, true);
  });
  return (
    <ul ref={ref} aria-label={label} className={`moving ${className}`}>
      {children}
    </ul>
  );
}
