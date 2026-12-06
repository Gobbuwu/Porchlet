import { createHmac } from "node:crypto";

// RFC 6238 TOTP as Supabase Auth checks it: HMAC-SHA1, 6 digits, 30 second steps (ADR 0050).

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Decodes RFC 4648 base32 (what Supabase's `totp.secret` is), ignoring case, spaces and padding. */
export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const index = BASE32.indexOf(ch);
    if (index < 0) throw new Error(`not base32: ${JSON.stringify(ch)}`);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The code for `key` (raw bytes) at `unixSeconds`, `digits` long. */
export function hotpAt(key: Buffer, unixSeconds: number, digits = 6, step = 30): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(unixSeconds / step)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** The current code for a base32 secret, as an authenticator app shows it. */
export function totpCode(base32Secret: string, unixSeconds = Math.floor(Date.now() / 1000)): string {
  return hotpAt(base32Decode(base32Secret), unixSeconds);
}
