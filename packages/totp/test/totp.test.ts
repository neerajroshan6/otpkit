import { describe, expect, it } from "vitest";
import { memoryStore } from "@otpkitjs/store-memory";
import { base32Decode, base32Encode, checkTotp, createTotpVerifier, generateTotp, generateTotpSecret, totpKeyUri } from "@otpkitjs/totp";

// RFC 6238 Appendix B test secrets.
const SHA1 = base32Encode(Buffer.from("12345678901234567890"));
const SHA256 = base32Encode(Buffer.from("12345678901234567890123456789012"));
const SHA512 = base32Encode(Buffer.from("1234567890123456789012345678901234567890123456789012345678901234"));

describe("RFC 6238 test vectors", () => {
  const vectors: Array<[number, string, string, string]> = [
    [59, "94287082", "46119246", "90693936"],
    [1111111109, "07081804", "68084774", "25091201"],
    [1111111111, "14050471", "67062674", "99943326"],
    [1234567890, "89005924", "91819424", "93441116"],
    [2000000000, "69279037", "90698825", "38618901"],
    [20000000000, "65353130", "77737706", "47863826"],
  ];
  it.each(vectors)("T=%i", (t, sha1, sha256, sha512) => {
    expect(generateTotp(SHA1, { at: t * 1000, digits: 8 })).toBe(sha1);
    expect(generateTotp(SHA256, { at: t * 1000, digits: 8, algorithm: "SHA256" })).toBe(sha256);
    expect(generateTotp(SHA512, { at: t * 1000, digits: 8, algorithm: "SHA512" })).toBe(sha512);
  });
});

describe("base32", () => {
  it("round-trips and ignores spaces, padding and case", () => {
    const bytes = Buffer.from("otpkit round trip");
    const encoded = base32Encode(bytes);
    expect(base32Decode(encoded.toLowerCase().replace(/(.{4})/g, "$1 ") + "==")).toEqual(bytes);
    expect(() => base32Decode("not!base32")).toThrow();
  });
});

describe("secrets and URIs", () => {
  it("generates 32-char base32 secrets and rejects short ones", () => {
    expect(generateTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
    expect(() => generateTotpSecret(8)).toThrow();
  });

  it("builds an otpauth URI", () => {
    expect(totpKeyUri({ secret: "JBSWY3DPEHPK3PXP", issuer: "Acme Co", account: "user@example.com" })).toBe(
      "otpauth://totp/Acme%20Co:user%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Acme+Co&algorithm=SHA1&digits=6&period=30",
    );
  });
});

describe("checkTotp", () => {
  const at = 1_700_000_000_000;
  const secret = generateTotpSecret();

  it("accepts the current step and ±1 step of drift, rejects 2 steps", () => {
    expect(checkTotp({ secret, token: generateTotp(secret, { at }), at })).toMatchObject({ ok: true, delta: 0 });
    expect(checkTotp({ secret, token: generateTotp(secret, { at: at - 30_000 }), at })).toMatchObject({ ok: true, delta: -1 });
    expect(checkTotp({ secret, token: generateTotp(secret, { at: at + 30_000 }), at })).toMatchObject({ ok: true, delta: 1 });
    expect(checkTotp({ secret, token: generateTotp(secret, { at: at - 60_000 }), at })).toEqual({ ok: false });
  });

  it("rejects malformed tokens", () => {
    expect(checkTotp({ secret, token: "12345", at })).toEqual({ ok: false });
    expect(checkTotp({ secret, token: "abcdef", at })).toEqual({ ok: false });
  });
});

describe("createTotpVerifier", () => {
  it("rejects a replayed token", async () => {
    let clock = 1_700_000_000_000;
    const now = () => clock;
    const verifier = createTotpVerifier({ store: memoryStore({ now }), now });
    const secret = generateTotpSecret();
    const token = generateTotp(secret, { at: clock });
    expect(await verifier.verify({ subject: "user-1", secret, token })).toEqual({ ok: true });
    clock += 10_000;
    expect(await verifier.verify({ subject: "user-1", secret, token })).toEqual({ ok: false, reason: "replayed" });
    // Another user with the same code is unaffected.
    expect(await verifier.verify({ subject: "user-2", secret, token })).toEqual({ ok: true });
  });

  it("locks a subject after maxAttempts, even for a correct token", async () => {
    const verifier = createTotpVerifier({ store: memoryStore(), maxAttempts: 3 });
    const secret = generateTotpSecret();
    for (let i = 0; i < 3; i++) expect(await verifier.verify({ subject: "u", secret, token: "000000" === generateTotp(secret) ? "111111" : "000000" })).toMatchObject({ reason: "invalid" });
    expect(await verifier.verify({ subject: "u", secret, token: generateTotp(secret) })).toEqual({ ok: false, reason: "too_many_attempts" });
  });
});
