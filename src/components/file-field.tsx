"use client";

import { useEffect, useRef } from "react";
import { MESSAGES } from "@/lib/auth/messages";
import { MAX_FILE_BYTES } from "@/lib/files";

function checkSize(input: HTMLInputElement) {
  const file = input.files?.[0];
  input.setCustomValidity(file && file.size > MAX_FILE_BYTES ? MESSAGES["file-too-large"] : "");
}

// The upload form's file field (issue #61). add_file refuses a file over the 4 MiB cap, and the
// form shows that answer. But a file well over it never reaches add_file: Next refuses a Server
// Action body over serverActions.bodySizeLimit (next.config.ts) with an error page, and the hosts
// refuse bodies over 4.5 MB before Porchlet runs (ADR 0036, Context). So, once React has
// hydrated, a picked file over the cap marks the field invalid and the browser won't post it (a
// file picked before hydration is checked when the field mounts).
// Without JavaScript, a file over the body limit still gets the error page (M3.md, #61).
export function FileField() {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) checkSize(ref.current);
  }, []);
  return (
    <label>
      File
      <input ref={ref} name="file" type="file" required onChange={(e) => checkSize(e.currentTarget)} />
    </label>
  );
}
