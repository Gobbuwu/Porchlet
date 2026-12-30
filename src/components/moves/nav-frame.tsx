"use client";

import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { flushSync } from "react-dom";

// The frame of the next page, drawn on the click (spec #299 D15, ADR 0075 decision 1). It holds only
// what the page on screen already shows, such as the text of the clicked link.
type Frame = {
  from: string;
  look: "workspace" | "owner" | "narrow" | "sectioned";
  title: string;
  heading?: string;
  menu?: { label: string; current: boolean }[];
  project?: { id: string; picture?: string };
};

function frameFor(link: HTMLAnchorElement, from: string): Frame | null {
  const to = new URL(link.href).pathname;
  const text = link.textContent?.trim() ?? "";
  if (to === "/w") return { from, look: "narrow", title: "Workspaces" };
  if (to === "/settings") return { from, look: "sectioned", title: "Settings" };
  const [, pid] = /^\/w\/[^/]+\/p\/([^/]+)$/.exec(to) ?? [];
  if (pid) {
    const picture = link.closest("li")?.querySelector("img")?.getAttribute("src") ?? undefined;
    return { from, look: "owner", title: text, project: { id: pid, picture } };
  }
  const [, section] = /^\/w\/[^/]+(?:\/(people|settings))?$/.exec(to) ?? [];
  if (section === undefined && !/^\/w\/[^/]+$/.test(to)) return null;
  const current = section === "people" ? "People" : section === "settings" ? "Settings" : "Projects";
  const nav = link.closest("main")?.querySelector('nav[aria-label="Workspace"]');
  const fromMenu = nav?.contains(link);
  return {
    from,
    look: "workspace",
    title: (fromMenu ? link.closest("main")?.querySelector("h1")?.textContent : text) ?? "",
    heading: current === "People" ? "Members" : current === "Settings" ? "Workspace settings" : "Projects",
    menu: nav ? [...nav.querySelectorAll("a")].map((a) => ({ label: a.textContent ?? "", current: a.textContent === current })) : undefined,
  };
}

export function NavFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [frame, setFrame] = useState<Frame | null>(null);
  // Once the address has changed, the frame is done with: Back must not bring it up again.
  if (frame && frame.from !== pathname) setFrame(null);

  useEffect(() => {
    // Runs after the link's own handler: defaultPrevented means Next.js took the click over.
    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element).closest?.("a");
      if (!link || !e.defaultPrevented || link.origin !== location.origin || link.pathname === location.pathname) return;
      const next = frameFor(link, location.pathname);
      if (!next) return;
      if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
        setFrame(next);
        return;
      }
      // The clicked project's name travels to the frame's heading.
      const name = next.project ? link.closest("h3") : null;
      const picture = next.project ? link.closest("li")?.querySelector("img") : null;
      if (name) name.style.viewTransitionName = `project-name-${next.project!.id}`;
      if (picture) picture.style.viewTransitionName = `project-picture-${next.project!.id}`;
      const transition = document.startViewTransition(() => flushSync(() => setFrame(next)));
      // Left on a hidden page it would clash with the same name later.
      void transition.finished.finally(() => {
        for (const el of [name, picture]) el?.style.removeProperty("view-transition-name");
      });
    };
    const onBack = () => setFrame(null);
    addEventListener("click", onClick);
    addEventListener("popstate", onBack);
    return () => {
      removeEventListener("click", onClick);
      removeEventListener("popstate", onBack);
    };
  }, []);

  const shown = frame?.from === pathname ? frame : null;
  return (
    <>
      {shown ? <FrameView frame={shown} /> : null}
      <div className={shown ? "leaving" : undefined}>{children}</div>
    </>
  );
}

function FrameView({ frame }: { frame: Frame }) {
  return (
    <main className={frame.look} aria-busy="true">
      <h1
        ref={(h1) => {
          if (h1 && frame.project) h1.style.viewTransitionName = `project-name-${frame.project.id}`;
        }}
      >
        {frame.title}
      </h1>
      {frame.menu ? (
        <div className="menu" aria-hidden="true">
          {frame.menu.map((item) => (
            <span key={item.label} className="button" aria-current={item.current ? "page" : undefined}>
              {item.label}
              {item.current ? <span className="tab-light" /> : null}
            </span>
          ))}
        </div>
      ) : null}
      {frame.heading ? <h2>{frame.heading}</h2> : null}
      {frame.project?.picture ? (
        // The picture the last page already loaded (ADR 0074 decision 9).
        // eslint-disable-next-line @next/next/no-img-element
        <img
          className="frame-picture"
          src={frame.project.picture}
          alt=""
          ref={(img) => {
            if (img) img.style.viewTransitionName = `project-picture-${frame.project!.id}`;
          }}
        />
      ) : null}
      <div className="empty-places" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
    </main>
  );
}
