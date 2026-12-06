import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { OtpStore } from "@otpkitjs/core";
import { base32Decode, base32Encode } from "./base32.js";

export { base32Decode, base32Encode };

export type TotpAlgorithm = "SHA1" | "SHA256" | "SHA512";

export interface TotpOptions {
  /** Defaults to SHA1, the only algorithm every authenticator app supports. */
  algorithm?: TotpAlgorithm;
  digits?: 6 | 7 | 8;
  /** Time step in seconds. */
  period?: number;
}

const defaults = (o: TotpOptions = {}) => ({ algorithm: o.algorithm ?? "SHA1", digits: o.digits ?? 6, period: o.period ?? 30 });

/** Generates a random base32 secret. 20 bytes matches the SHA1 block size per RFC 4226. */
export function generateTotpSecret(bytes = 20): string {
  if (bytes < 16) throw new Error("TOTP secrets need at least 16 bytes");
  return base32Encode(randomBytes(bytes));
}

/** Builds the `otpauth://` URI that authenticator apps read from a QR code. */
export function totpKeyUri(params: { secret: string; issuer: string; account: string } & TotpOptions): string {
  const { algorithm, digits, period } = defaults(params);
  const label = `${encodeURIComponent(params.issuer)}:${encodeURIComponent(params.account)}`;
  const query = new URLSearchParams({ secret: params.secret, issuer: params.issuer, algorithm, digits: String(digits), period: String(period) });
  return `otpauth://totp/${label}?${query.toString()}`;
}

function hotp(key: Buffer, counter: number, algorithm: TotpAlgorithm, digits: number): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(algorithm.toLowerCase(), key).update(buf).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return String(binary).padStart(digits, "0");
}

/** Generates the TOTP code for a time (epoch milliseconds, default now). */
export function generateTotp(secret: string, options: TotpOptions & { at?: number } = {}): string {
  const { algorithm, digits, period } = defaults(options);
  return hotp(base32Decode(secret), Math.floor((options.at ?? Date.now()) / 1000 / period), algorithm, digits);
}

export type TotpCheck = { ok: true; step: number; delta: number } | { ok: false };

/**
 * Checks a token against the current step and `window` steps either side
 * (default 1, i.e. ±30 s for clock drift). Stateless: it does not stop
 * replays. Use `createTotpVerifier` for that.
 */
export function checkTotp(params: { secret: string; token: string; window?: number; at?: number } & TotpOptions): TotpCheck {
  const { algorithm, digits, period } = defaults(params);
  const token = params.token.replace(/\s/g, "");
  if (!/^\d+$/.test(token) || token.length !== digits) return { ok: false };
  const key = base32Decode(params.secret);
  const current = Math.floor((params.at ?? Date.now()) / 1000 / period);
  const window = params.window ?? 1;
  let match: TotpCheck = { ok: false };
  // Checks every step so timing does not reveal which one matched.
  for (let delta = -window; delta <= window; delta++) {
    const candidate = hotp(key, current + delta, algorithm, digits);
    if (timingSafeEqual(Buffer.from(candidate), Buffer.from(token)) && !match.ok) match = { ok: true, step: current + delta, delta };
  }
  return match;
}

export interface TotpVerifierOptions extends TotpOptions {
  /** Any otpkit store; used for replay protection and attempt limits. */
  store: OtpStore;
  window?: number;
  /** Verify calls allowed per subject within `attemptWindowSec`, right or wrong. */
  maxAttempts?: number;
  attemptWindowSec?: number;
  now?: () => number;
}

export type TotpVerifyResult = { ok: true } | { ok: false; reason: "invalid" | "replayed" | "too_many_attempts" };

/**
 * Stateful TOTP verifier: rejects a token reused within its validity window
 * and limits wrong guesses per subject (user ID). Store each user's secret
 * encrypted at rest; this package never persists secrets.
 */
export function createTotpVerifier(options: TotpVerifierOptions) {
  const { store } = options;
  const { period } = defaults(options);
  const window = options.window ?? 1;
  const maxAttempts = options.maxAttempts ?? 10;
  const attemptWindowSec = options.attemptWindowSec ?? 300;
  const now = options.now ?? Date.now;
  const subjectKey = (tenantId: string, subject: string) => `${tenantId}:${createHash("sha256").update(subject).digest("hex")}`;

  return {
    async verify(params: { subject: string; secret: string; token: string; tenantId?: string }): Promise<TotpVerifyResult> {
      const key = subjectKey(params.tenantId ?? "default", params.subject);
      // Counts every attempt before checking, so a lockout also blocks correct tokens.
      if ((await store.hit(`totp:attempts:${key}`, attemptWindowSec)) > maxAttempts) return { ok: false, reason: "too_many_attempts" };
      const check = checkTotp({ ...options, secret: params.secret, token: params.token, window, at: now() });
      if (!check.ok) return { ok: false, reason: "invalid" };
      const uses = await store.hit(`totp:used:${key}:${check.step}`, period * (2 * window + 1));
      return uses > 1 ? { ok: false, reason: "replayed" } : { ok: true };
    },
  };
}
