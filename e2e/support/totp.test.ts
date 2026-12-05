import { expect, test } from "@playwright/test";
import { base32Decode, hotpAt, totpCode } from "./totp";

// RFC 6238 appendix B, SHA-1 secret "12345678901234567890", the 8-digit values cut to 6 digits.
const SECRET = Buffer.from("12345678901234567890", "ascii");
const VECTORS: [number, string][] = [
  [59, "287082"],
  [1111111109, "081804"],
  [1111111111, "050471"],
  [1234567890, "005924"],
  [2000000000, "279037"],
];

for (const [time, code] of VECTORS) {
  test(`RFC 6238 appendix B: T=${time} gives ${code}`, () => {
    expect(hotpAt(SECRET, time)).toBe(code);
  });
}

test("base32 secrets decode, and totpCode agrees with the raw key", () => {
  // base32("12345678901234567890"), as a Supabase secret would be written.
  const base32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  expect(base32Decode(base32).equals(SECRET)).toBe(true);
  expect(base32Decode(base32.toLowerCase().replace(/(.{8})/g, "$1 ")).equals(SECRET)).toBe(true);
  expect(totpCode(base32, 1111111109)).toBe("081804");
  expect(() => base32Decode("not base32!")).toThrow();
});
