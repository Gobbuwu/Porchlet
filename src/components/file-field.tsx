"use client";

import { useEffect, useRef, useState } from "react";
import { MESSAGES } from "@/lib/auth/messages";
import { MAX_FILE_BYTES } from "@/lib/files";
import { smallCopy } from "@/lib/small-copy";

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
export function FileField({
  label = "File",
  accept,
  withSmallCopy = false,
}: {
  label?: string;
  accept?: string;
  /** For an owner: an image picked here also posts a small copy of itself, as "small" (ADR 0074). */
  withSmallCopy?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const smallRef = useRef<HTMLInputElement>(null);
  const drawing = useRef<Promise<void> | null>(null);
  const waiting = useRef(false);
  const [tooLarge, setTooLarge] = useState(false);
  const check = (input: HTMLInputElement) => {
    const file = input.files?.[0];
    const over = !!file && file.size > MAX_FILE_BYTES;
    if (over) input.value = "";
    setTooLarge(over);
    const small = smallRef.current;
    if (!small) return;
    small.value = "";
    drawing.current = null;
    if (!file || over) return;
    const job = smallCopy(file).then((copy) => {
      // A newer pick has its own job; this one's picture is no longer in the field.
      if (drawing.current !== job) return;
      drawing.current = null;
      if (!copy) return;
      const data = new DataTransfer();
      data.items.add(copy);
      small.files = data.files;
    });
    drawing.current = job;
  };
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    check(input);
    // A submit while the copy is still being drawn waits for it. smallCopy never rejects.
    const form = input.form;
    const wait = (event: SubmitEvent) => {
      if (!drawing.current) return;
      event.preventDefault();
      // A second press while waiting must not send the file twice.
      if (waiting.current) return;
      waiting.current = true;
      const { submitter } = event;
      void drawing.current.then(() => {
        waiting.current = false;
        form?.requestSubmit(submitter);
      });
    };
    form?.addEventListener("submit", wait);
    return () => form?.removeEventListener("submit", wait);
  }, []);
  return (
    <>
      <label>
        {label}
        <input ref={ref} name="file" type="file" accept={accept} required onChange={(e) => check(e.currentTarget)} />
      </label>
      {withSmallCopy ? <input ref={smallRef} name="small" type="file" hidden /> : null}
      {tooLarge ? (
        <p role="alert" className="error">
          {MESSAGES["file-too-large"]}
        </p>
      ) : null}
    </>
  );
}
