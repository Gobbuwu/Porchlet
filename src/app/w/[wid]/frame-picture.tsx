"use client";

// Every file is `no-store`, so a picture shown again is fetched again unless something in the page
// still holds the element that loaded it (ADR 0074 decision 9). Held in memory only.
const kept = new Map<string, HTMLImageElement>();

export function FramePicture({ src, alt }: { src: string; alt: string }) {
  return (
    // next/image would fetch through the optimizer, without the member's session.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      ref={(img) => {
        if (img && !kept.has(src)) kept.set(src, img);
      }}
    />
  );
}
