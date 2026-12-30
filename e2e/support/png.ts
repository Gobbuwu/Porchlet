import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

// A real PNG made in the test, so the browser can draw it. `noise` pixels barely compress, which is
// what makes a small copy work to stay under its size limit.
export function png(width: number, height: number, { noise = false } = {}): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x66);
  for (let y = 0; y < height; y++) {
    const start = y * (width * 3 + 1);
    rows[start] = 0; // no filter
    if (noise) randomBytes(width * 3).copy(rows, start + 1);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
