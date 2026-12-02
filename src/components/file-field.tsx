"use client";

import { useEffect, useRef, useState } from "react";
import { MESSAGES } from "@/lib/auth/messages";
import { MAX_FILE_BYTES } from "@/lib/files";

// The upload form's file field (issue #61). add_file refuses a file over the 4 MiB cap, and the
// form shows that answer. But a file well over it never reaches add_file: Next refuses a Server
// Action body over serverActions.bodySizeLimit (next.config.ts) with an error page, and the hosts
// refuse bodies over 4.5 MB before Porchlet runs (ADR 0036, Context). So, once React has
// hydrated, a picked file over the cap is taken out of the field, with the message shown beside
// it; the field is required, so nothing is posted (a file picked before hydration is checked when
// the field mounts). It doesn't use setCustomValidity: a custom validity message on this field
// crashed headless Firefox's page in CI (runs 46809916314, 46810872686, 46812353544), and the
// smaller files that leave the message empty did not. Without JavaScript, a file over the body
// limit still gets the error page (M3.md section 21).
export function FileField() {
  const ref = useRef<HTMLInputElement>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const check = (input: HTMLInputElement) => {
    const file = input.files?.[0];
    const over = !!file && file.size > MAX_FILE_BYTES;
    if (over) input.value = "";
    setTooLarge(over);
  };
  useEffect(() => {
    if (ref.current) check(ref.current);
  }, []);
  return (
    <>
      <label>
        File
        <input ref={ref} name="file" type="file" required onChange={(e) => check(e.currentTarget)} />
      </label>
      {tooLarge ? (
        <p role="alert" className="error">
          {MESSAGES["file-too-large"]}
        </p>
      ) : null}
    </>
  );
}
