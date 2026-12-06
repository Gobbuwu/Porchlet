// A factor that is being set up on /settings (ADR 0050, ADR 0054): Supabase Auth hands out the QR
// image and the secret once, when the factor is enrolled, and a native form post cannot carry them
// through its redirect (ADR 0018). So they wait in a short-lived HttpOnly cookie until the code
// confirms the factor. The cookie holds the secret of a factor that does nothing until it is
// verified, for the user whose browser it is in, for ten minutes.

import { cookies, headers } from "next/headers";
import { isHttps } from "@/lib/http";
import { hardenCookie } from "@/lib/supabase/config";

const COOKIE = "porchlet-mfa-enrol";
export const ENROL_MAX_AGE = 10 * 60;

export function enrolCookieName(secure: boolean): string {
  return secure ? `__Host-${COOKIE}` : COOKIE;
}

/** Sets the cookie to `value`, or removes it (null), with the same attributes either way, which a __Host- cookie needs. */
export async function setPendingCookie(value: string | null): Promise<void> {
  const secure = isHttps(await headers());
  (await cookies()).set(enrolCookieName(secure), value ?? "", {
    ...hardenCookie({}, secure),
    sameSite: "strict",
    maxAge: value ? ENROL_MAX_AGE : 0,
  });
}

export type PendingFactor = {
  id: string;
  secret: string;
  /** The QR code as a data: image URL (see qrImage). */
  qr: string;
};

// What the cookie stores: the QR as its module grid, 1 bit per module, because the SVG Supabase
// returns is one <rect> per module (about 320 kB for the 65 x 65 grid, measured), far over a cookie's
// 4 kB, while the grid is about 530 bytes.
type Stored = { i: string; s: string; n: number; g: string };

const RECT = /<rect x="(\d+)" y="(\d+)" width="(\d+)" height="\d+" style="fill:(black|white);/g;

/**
 * The module grid of the QR code in Supabase's SVG data URL (one <rect> per module, black or
 * white), as rows of 0 and 1, or null when the SVG is not in that shape (the caller then refuses to
 * show a code it can't draw, rather than showing a wrong one).
 */
export function readQrGrid(dataUrl: string): number[][] | null {
  const cells: { x: number; y: number; on: boolean }[] = [];
  let step = 0;
  for (const m of dataUrl.matchAll(RECT)) {
    const w = Number(m[3]);
    if (step === 0) step = w;
    if (w !== step) return null;
    cells.push({ x: Number(m[1]), y: Number(m[2]), on: m[4] === "black" });
  }
  if (cells.length === 0 || step <= 0) return null;
  const x0 = Math.min(...cells.map((c) => c.x));
  const y0 = Math.min(...cells.map((c) => c.y));
  const size = Math.round(Math.sqrt(cells.length));
  if (size * size !== cells.length || size < 21 || size > 177) return null;
  const grid = Array.from({ length: size }, () => new Array<number>(size).fill(-1));
  for (const c of cells) {
    const col = (c.x - x0) / step;
    const row = (c.y - y0) / step;
    if (!Number.isInteger(col) || !Number.isInteger(row) || col >= size || row >= size || grid[row][col] !== -1) return null;
    grid[row][col] = c.on ? 1 : 0;
  }
  return grid;
}

const QUIET = 4; // modules of white around the code (the QR standard's minimum)

/** The grid as a small SVG data URL, with its quiet zone. */
export function qrImage(grid: number[][]): string {
  const size = grid.length + 2 * QUIET;
  let path = "";
  grid.forEach((row, y) =>
    row.forEach((on, x) => {
      if (on) path += `M${x + QUIET} ${y + QUIET}h1v1h-1z`;
    }),
  );
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">` +
    `<rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** The cookie's value for a factor just enrolled, or null when its QR can't be read. */
export function encodePending(id: string, secret: string, qrDataUrl: string): string | null {
  const grid = readQrGrid(qrDataUrl);
  if (!grid) return null;
  const bits = grid.flat();
  const bytes = Buffer.alloc(Math.ceil(bits.length / 8));
  bits.forEach((bit, i) => {
    if (bit) bytes[i >> 3] |= 0x80 >> (i & 7);
  });
  const stored: Stored = { i: id, s: secret, n: grid.length, g: bytes.toString("base64url") };
  return Buffer.from(JSON.stringify(stored)).toString("base64url");
}

const SECRET = /^[A-Z2-7]{16,128}$/;
const FACTOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The factor in the cookie's value; null for a missing or malformed one (the visitor can edit it). */
export function decodePending(value: string | undefined): PendingFactor | null {
  if (!value) return null;
  try {
    const stored = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<Stored>;
    const { i, s, n, g } = stored;
    if (typeof i !== "string" || !FACTOR_ID.test(i) || typeof s !== "string" || !SECRET.test(s)) return null;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 21 || n > 177 || typeof g !== "string") return null;
    const bytes = Buffer.from(g, "base64url");
    if (bytes.length !== Math.ceil((n * n) / 8)) return null;
    const grid = Array.from({ length: n }, (_, y) =>
      Array.from({ length: n }, (_, x) => {
        const k = y * n + x;
        return (bytes[k >> 3] >> (7 - (k & 7))) & 1;
      }),
    );
    return { id: i, secret: s, qr: qrImage(grid) };
  } catch {
    return null;
  }
}
