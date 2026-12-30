"use client";

import { useLayoutEffect, useRef } from "react";
import { useFormStatus } from "react-dom";

// Put inside a form, these show what it is doing before the server answers.

/** The door stops rattling while a new code is checked, so a second wrong one rattles again. */
export function Pending() {
  return useFormStatus().pending ? <span hidden data-pending="" /> : null;
}

/** Approve shows at once (spec #299 D10): the lamp dims, and comes back if the server refuses. */
export function DimsLamp() {
  const { pending, data } = useFormStatus();
  const approving = pending && data?.get("decision") === "approved";
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const scene = ref.current?.closest<HTMLElement>("[data-lamp]");
    if (!approving || !scene) return;
    const before = scene.dataset.lamp;
    scene.dataset.lamp = "dim";
    return () => {
      scene.dataset.lamp = before;
    };
  }, [approving]);
  return <span ref={ref} hidden />;
}
