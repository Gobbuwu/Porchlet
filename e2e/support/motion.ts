import type { Page } from "@playwright/test";

// Records every animation that runs, view transitions' included, every security policy report, and
// each time the door's overlay appears and goes (spec #299 D15, D22). Add before the first goto.
export type Animation = { name: string; pseudo: string; duration: number };
export type DoorEvent = { door: string; length: string | null; shownAt: number; goneAt: number | null };
type Recorded = { animations: Animation[]; violations: string[]; doors: DoorEvent[] };

export async function recordMotion(page: Page) {
  await page.addInitScript(() => {
    const record: Recorded = { animations: [], violations: [], doors: [] };
    (window as unknown as { porchletRecord: Recorded }).porchletRecord = record;
    document.addEventListener("securitypolicyviolation", (e) => record.violations.push(`${e.violatedDirective} ${e.blockedURI}`));
    const seen = new Set<globalThis.Animation>();
    const open = new Map<Element, DoorEvent>();
    const frame = () => {
      for (const a of document.getAnimations()) {
        if (seen.has(a)) continue;
        seen.add(a);
        const effect = a.effect as KeyframeEffect | null;
        record.animations.push({
          name: (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? "",
          pseudo: effect?.pseudoElement ?? "",
          duration: Number(effect?.getTiming().duration) || 0,
        });
      }
      const doors = new Set(document.querySelectorAll('[data-door="open"], [data-door="close"]'));
      for (const el of doors) {
        if (open.has(el)) continue;
        const event = { door: el.getAttribute("data-door")!, length: el.getAttribute("data-length"), shownAt: performance.now(), goneAt: null };
        open.set(el, event);
        record.doors.push(event);
      }
      for (const [el, event] of open) {
        if (doors.has(el)) continue;
        event.goneAt = performance.now();
        open.delete(el);
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

// The recorder looks once a frame, so a page can change just before it does. Two frames later it has
// looked: without the wait, a door that had just gone was read as still open (#364's CI).
export const recorded = (page: Page): Promise<Recorded> =>
  page.evaluate(
    () =>
      new Promise<Recorded>((resolve) => {
        const answer = () => resolve((window as unknown as { porchletRecord: Recorded }).porchletRecord);
        requestAnimationFrame(() => requestAnimationFrame(answer));
      }),
  );

/** Milliseconds from a click on `link` until a heading of this level with this text can be seen. */
export async function headingAfterClick(page: Page, link: ReturnType<Page["getByRole"]>, level: number, text: string): Promise<number> {
  await link.evaluate(
    (element, { level, text }) => {
      const w = window as unknown as { porchletHeading: Promise<number> };
      w.porchletHeading = new Promise((resolve) => {
        element.addEventListener(
          "click",
          () => {
            const start = performance.now();
            const look = () => {
              const found = [...document.querySelectorAll<HTMLElement>(`h${level}`)].some(
                (h) => h.textContent?.trim() === text && h.getClientRects().length > 0,
              );
              if (found) resolve(performance.now() - start);
              else requestAnimationFrame(look);
            };
            requestAnimationFrame(look);
          },
          { once: true, capture: true },
        );
      });
    },
    { level, text },
  );
  await link.click();
  return page.evaluate(() => (window as unknown as { porchletHeading: Promise<number> }).porchletHeading);
}
