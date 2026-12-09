import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFieldCipher, OtpError } from "@otpkitjs/core";

const KEY_A = randomBytes(32).toString("base64");
const KEY_B = randomBytes(32).toString("base64");
const INDEX_SECRET = "index-secret-that-is-at-least-32-bytes";
// Synthetic test number only.
const PHONE = "9000000001";

const cipher = (current = "a") => createFieldCipher({ keys: { a: KEY_A, b: KEY_B }, currentKeyId: current, indexSecret: INDEX_SECRET });

function expectOtpError(fn: () => unknown, code: string) {
  expect(fn).toThrow(expect.objectContaining({ code }) as unknown as Error);
  try { fn(); } catch (e) { expect(e).toBeInstanceOf(OtpError); }
}

describe("createFieldCipher", () => {
  it("round-trips and never stores the plaintext", () => {
    const token = cipher().encrypt(PHONE, "users.mobile");
    expect(token).toMatch(/^ofc1\.a\./);
    expect(token).not.toContain(PHONE);
    expect(cipher().decrypt(token, "users.mobile")).toBe(PHONE);
  });

  it("uses a fresh IV, so equal values give different tokens", () => {
    expect(cipher().encrypt(PHONE)).not.toBe(cipher().encrypt(PHONE));
  });

  it("fails on a wrong context, a tampered token or an unknown key", () => {
    const token = cipher().encrypt(PHONE, "users.mobile");
    expectOtpError(() => cipher().decrypt(token, "leads.mobile"), "INVALID_INPUT");
    const parts = token.split(".");
    const flipped = Buffer.from(parts[4]!, "base64url");
    flipped[0] = flipped[0]! ^ 1;
    parts[4] = flipped.toString("base64url");
    expectOtpError(() => cipher().decrypt(parts.join("."), "users.mobile"), "INVALID_INPUT");
    expectOtpError(() => cipher().decrypt(token.replace("ofc1.a.", "ofc1.z."), "users.mobile"), "INVALID_INPUT");
    expectOtpError(() => cipher().decrypt("not-a-token"), "INVALID_INPUT");
  });

  it("decrypts values under a retired key and flags them for re-encryption", () => {
    const old = cipher("a").encrypt(PHONE);
    const rotated = cipher("b");
    expect(rotated.decrypt(old)).toBe(PHONE);
    expect(rotated.needsReencrypt(old)).toBe(true);
    expect(rotated.needsReencrypt(rotated.encrypt(PHONE))).toBe(false);
  });

  it("gives a stable blind index per context that hides the value", () => {
    const idx = cipher().blindIndex(PHONE, "mobile");
    expect(idx).toMatch(/^[0-9a-f]{64}$/);
    expect(cipher("b").blindIndex(PHONE, "mobile")).toBe(idx);
    expect(cipher().blindIndex(PHONE, "email")).not.toBe(idx);
    expect(cipher().blindIndex("9000000002", "mobile")).not.toBe(idx);
  });

  it("rejects bad configuration", () => {
    expectOtpError(() => createFieldCipher({ keys: { a: "c2hvcnQ=" }, currentKeyId: "a", indexSecret: INDEX_SECRET }), "INVALID_CONFIG");
    expectOtpError(() => createFieldCipher({ keys: { a: KEY_A }, currentKeyId: "b", indexSecret: INDEX_SECRET }), "INVALID_CONFIG");
    expectOtpError(() => createFieldCipher({ keys: { a: KEY_A }, currentKeyId: "a", indexSecret: "short" }), "INVALID_CONFIG");
    expectOtpError(() => createFieldCipher({ keys: { "bad id": KEY_A }, currentKeyId: "bad id", indexSecret: INDEX_SECRET }), "INVALID_CONFIG");
  });
});
