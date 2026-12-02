import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";

const DIGITS = "0123456789";
// Leaves out 0/O, 1/I/L so codes are easy to read and type.
const ALPHANUMERIC = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function generateCode(length: number, type: "numeric" | "alphanumeric"): string {
  const alphabet = type === "numeric" ? DIGITS : ALPHANUMERIC;
  let code = "";
  for (let i = 0; i < length; i++) code += alphabet[randomInt(alphabet.length)];
  return code;
}

export function generateRequestId(): string {
  return randomUUID();
}

export function hmac(secret: string, ...parts: string[]): string {
  // Length-prefixing each part prevents "a:b"+"c" colliding with "a"+"b:c".
  const h = createHmac("sha256", secret);
  for (const p of parts) h.update(`${Buffer.byteLength(p)}:${p}`);
  return h.digest("hex");
}

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Masks a phone number or email for logs, e.g. `******3210`, `j***@example.com`. */
export function maskRecipient(recipient: string): string {
  const at = recipient.indexOf("@");
  if (at > 0) return `${recipient[0]}***${recipient.slice(at)}`;
  return recipient.length <= 4 ? "****" : `${"*".repeat(recipient.length - 4)}${recipient.slice(-4)}`;
}
