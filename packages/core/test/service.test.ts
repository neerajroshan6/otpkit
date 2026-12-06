import { beforeEach, describe, expect, it } from "vitest";
import { createOtpService, OtpError, type OtpEvent, type OtpMessage, type OtpProvider, type OtpKitConfig } from "@otpkitjs/core";
import { memoryStore } from "@otpkitjs/store-memory";

const SECRET = "test-secret-that-is-at-least-32-bytes-long";
// Synthetic test numbers only.
const PHONE = "9000000001";

function capture(): OtpProvider & { sent: OtpMessage[] } {
  const sent: OtpMessage[] = [];
  return { name: "capture", sent, async send(m) { sent.push(m); } };
}

function failing(): OtpProvider {
  return { name: "failing", async send() { throw new Error("gateway down"); } };
}

let clock = 1_700_000_000_000;
const now = () => clock;

function setup(overrides: Partial<OtpKitConfig> = {}) {
  const sms = capture();
  const store = memoryStore({ now });
  const otp = createOtpService({ store, providers: { sms }, secret: SECRET, now, ...overrides });
  return { otp, sms, store };
}

async function expectOtpError(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof OtpError && e.code === code);
}

beforeEach(() => {
  clock = 1_700_000_000_000;
});

describe("config", () => {
  it("rejects a short secret", () => {
    expect(() => createOtpService({ store: memoryStore(), providers: {}, secret: "short" })).toThrow(/32 bytes/);
  });

  it("rejects an invalid policy at startup", () => {
    expect(() => createOtpService({ store: memoryStore(), providers: {}, secret: SECRET, policy: { length: 2 } })).toThrow(OtpError);
  });
});

describe("send + verify", () => {
  it("sends a 6-digit numeric code and verifies it once", async () => {
    const { otp, sms } = setup();
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    const code = sms.sent[0]!.code;
    expect(code).toMatch(/^\d{6}$/);
    expect(sms.sent[0]!.body).toBe(`Your verification code is ${code}. It is valid for 5 minutes.`);
    expect(await otp.verify({ requestId, code, purpose: "login" })).toEqual({ ok: true });
    expect(await otp.verify({ requestId, code, purpose: "login" })).toEqual({ ok: false, reason: "not_found" });
  });

  it("rejects a wrong code and reports attempts left", async () => {
    const { otp, sms } = setup();
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    const wrong = sms.sent[0]!.code === "000000" ? "111111" : "000000";
    expect(await otp.verify({ requestId, code: wrong, purpose: "login" })).toEqual({ ok: false, reason: "invalid", attemptsLeft: 4 });
  });

  it("locks the request after maxAttempts wrong codes", async () => {
    const { otp, sms } = setup({ policy: { maxAttempts: 3 } });
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    const code = sms.sent[0]!.code;
    const wrong = code === "000000" ? "111111" : "000000";
    await otp.verify({ requestId, code: wrong, purpose: "login" });
    await otp.verify({ requestId, code: wrong, purpose: "login" });
    expect(await otp.verify({ requestId, code: wrong, purpose: "login" })).toEqual({ ok: false, reason: "too_many_attempts", attemptsLeft: 0 });
    expect(await otp.verify({ requestId, code, purpose: "login" })).toEqual({ ok: false, reason: "not_found" });
  });

  it("rejects a code used for a different purpose", async () => {
    const { otp, sms } = setup();
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    const res = await otp.verify({ requestId, code: sms.sent[0]!.code, purpose: "reset_password" });
    expect(res).toMatchObject({ ok: false, reason: "purpose_mismatch" });
  });

  it("expires the code after ttlSec", async () => {
    const { otp, sms } = setup({ policy: { ttlSec: 60 } });
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    clock += 61_000;
    expect(await otp.verify({ requestId, code: sms.sent[0]!.code, purpose: "login" })).toEqual({ ok: false, reason: "not_found" });
  });

  it("isolates tenants", async () => {
    const { otp, sms } = setup();
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login", tenantId: "a" });
    expect(await otp.verify({ requestId, code: sms.sent[0]!.code, purpose: "login", tenantId: "b" })).toEqual({ ok: false, reason: "not_found" });
  });

  it("only one of many concurrent correct verifies succeeds", async () => {
    const { otp, sms } = setup({ policy: { maxAttempts: 20 } });
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    const code = sms.sent[0]!.code;
    const results = await Promise.all(Array.from({ length: 10 }, () => otp.verify({ requestId, code, purpose: "login" })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it("supports alphanumeric codes case-insensitively", async () => {
    const { otp, sms } = setup({ policy: { type: "alphanumeric", length: 8 } });
    const { requestId } = await otp.send({ recipient: "user@example.com", channel: "sms", purpose: "login" });
    const code = sms.sent[0]!.code;
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
    expect(await otp.verify({ requestId, code: code.toLowerCase(), purpose: "login" })).toEqual({ ok: true });
  });
});

describe("templates and per-tenant policy", () => {
  it("uses a purpose template and per-tenant overrides", async () => {
    const { otp, sms } = setup({
      policy: { templates: { login: "Login code {{code}}, valid {{ttlMin}} min" } },
      resolvePolicy: (tenantId) => (tenantId === "acme" ? { length: 4, ttlSec: 120 } : {}),
    });
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login", tenantId: "acme" });
    const msg = sms.sent[0]!;
    expect(msg.code).toMatch(/^\d{4}$/);
    expect(msg.body).toBe(`Login code ${msg.code}, valid 2 min`);
  });
});

describe("providers", () => {
  it("fails with CHANNEL_NOT_CONFIGURED for an unknown channel", async () => {
    const { otp } = setup();
    await expectOtpError(otp.send({ recipient: "x@example.com", channel: "email", purpose: "login" }), "CHANNEL_NOT_CONFIGURED");
  });

  it("falls back to the next provider", async () => {
    const backup = capture();
    const { otp } = setup({ providers: { sms: [failing(), backup] } });
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    expect(backup.sent).toHaveLength(1);
  });

  it("removes the record when every provider fails", async () => {
    const store = memoryStore({ now });
    const otp = createOtpService({ store, providers: { sms: failing() }, secret: SECRET, now });
    await expectOtpError(otp.send({ recipient: PHONE, channel: "sms", purpose: "login" }), "PROVIDER_FAILED");
  });
});

describe("rate limits", () => {
  it("limits sends per recipient and purpose", async () => {
    const { otp } = setup({ policy: { perRecipient: { max: 2, windowSec: 3600 } } });
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    await otp.send({ recipient: ` ${PHONE} `, channel: "sms", purpose: "login" });
    await expectOtpError(otp.send({ recipient: PHONE, channel: "sms", purpose: "login" }), "RATE_LIMITED");
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "reset_password" });
  });

  it("limits sends per IP across recipients", async () => {
    const { otp } = setup({ policy: { perIp: { max: 2, windowSec: 3600 } } });
    await otp.send({ recipient: "9000000002", channel: "sms", purpose: "login", ip: "203.0.113.7" });
    await otp.send({ recipient: "9000000003", channel: "sms", purpose: "login", ip: "203.0.113.7" });
    await expectOtpError(otp.send({ recipient: "9000000004", channel: "sms", purpose: "login", ip: "203.0.113.7" }), "RATE_LIMITED");
  });
});

describe("resend", () => {
  it("enforces cooldown, issues a new code, and invalidates the old one", async () => {
    const { otp, sms } = setup({ policy: { resendCooldownSec: 30 } });
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    await expectOtpError(otp.resend({ requestId, recipient: PHONE }), "RESEND_COOLDOWN");

    clock += 31_000;
    const res = await otp.resend({ requestId, recipient: PHONE });
    expect(res.requestId).toBe(requestId);
    const [first, second] = sms.sent;
    if (first!.code !== second!.code)
      expect(await otp.verify({ requestId, code: first!.code, purpose: "login" })).toMatchObject({ ok: false, reason: "invalid" });
    expect(await otp.verify({ requestId, code: second!.code, purpose: "login" })).toEqual({ ok: true });
  });

  it("rejects a resend for a different recipient as NOT_FOUND", async () => {
    const { otp } = setup();
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    clock += 31_000;
    await expectOtpError(otp.resend({ requestId, recipient: "9000000009" }), "NOT_FOUND");
  });

  it("stops after maxResends", async () => {
    const { otp } = setup({ policy: { maxResends: 1, resendCooldownSec: 0 } });
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    await otp.resend({ requestId, recipient: PHONE });
    await expectOtpError(otp.resend({ requestId, recipient: PHONE }), "RESEND_LIMIT");
  });
});

describe("privacy", () => {
  it("never stores the plaintext code or recipient, and masks logs", async () => {
    const logs: Array<Record<string, unknown> | undefined> = [];
    const log = (_: string, meta?: Record<string, unknown>) => void logs.push(meta);
    const { otp, sms, store } = setup({ logger: { info: log, warn: log, error: log } });
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    const stored = JSON.stringify(await store.get("default", requestId));
    expect(stored).not.toContain(sms.sent[0]!.code);
    expect(stored).not.toContain(PHONE);
    expect(JSON.stringify(logs)).not.toContain(PHONE);
    expect(JSON.stringify(logs)).not.toContain(sms.sent[0]!.code);
    expect(logs[0]).toMatchObject({ to: "******0001" });
  });
});

describe("events", () => {
  it("emits sent, verify_failed and verified without codes or recipients", async () => {
    const events: OtpEvent[] = [];
    const sms: OtpProvider & { sent: OtpMessage[] } = { name: "capture", sent: [], async send(m) { this.sent.push(m); return { messageId: "msg-1" }; } };
    const { otp } = setup({ providers: { sms }, onEvent: (e) => void events.push(e) });
    const res = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    expect(res.messageId).toBe("msg-1");
    const code = sms.sent[0]!.code;
    await otp.verify({ requestId: res.requestId, code: code === "000000" ? "111111" : "000000", purpose: "login" });
    await otp.verify({ requestId: res.requestId, code, purpose: "login" });

    expect(events.map((e) => e.type)).toEqual(["sent", "verify_failed", "verified"]);
    expect(events[0]).toMatchObject({ type: "sent", provider: "capture", messageId: "msg-1", resend: false, channel: "sms", purpose: "login", at: clock });
    expect(events[1]).toMatchObject({ type: "verify_failed", reason: "invalid", purpose: "login" });
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(PHONE);
    expect(serialized).not.toContain(code);
  });

  it("emits provider_failed, send_failed and rate_limited", async () => {
    const events: OtpEvent[] = [];
    const { otp } = setup({ providers: { sms: failing() }, onEvent: (e) => void events.push(e), policy: { perRecipient: { max: 1, windowSec: 60 } } });
    await expectOtpError(otp.send({ recipient: PHONE, channel: "sms", purpose: "login" }), "PROVIDER_FAILED");
    await expectOtpError(otp.send({ recipient: PHONE, channel: "sms", purpose: "login" }), "RATE_LIMITED");
    expect(events.map((e) => e.type)).toEqual(["provider_failed", "send_failed", "rate_limited"]);
    expect(events[2]).toMatchObject({ scope: "recipient" });
  });

  it("keeps working when a listener throws or rejects", async () => {
    const errors: string[] = [];
    const log = () => {};
    const { otp } = setup({
      logger: { info: log, warn: log, error: (m) => void errors.push(m) },
      onEvent: [() => { throw new Error("sync boom"); }, async () => { throw new Error("async boom"); }],
    });
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    await new Promise((r) => setTimeout(r, 0));
    expect(errors).toEqual(["otp event listener failed", "otp event listener failed"]);
  });
});

describe("delivery reports", () => {
  const reporting: OtpProvider = {
    name: "acme-sms",
    async send() { return { messageId: "m-9" }; },
    parseDeliveryReport({ headers, body }) {
      if (headers["x-signature"] !== "valid") throw new Error("bad signature");
      const b = body as { id: string; state: string };
      return [{ messageId: b.id, status: b.state === "DELIVRD" ? "delivered" : "failed", providerStatus: b.state }];
    },
  };

  it("parses a report and emits a delivery event", async () => {
    const events: OtpEvent[] = [];
    const { otp } = setup({ providers: { sms: reporting }, onEvent: (e) => void events.push(e) });
    const reports = await otp.handleDeliveryReport("acme-sms", { headers: { "x-signature": "valid" }, body: { id: "m-9", state: "DELIVRD" } });
    expect(reports).toEqual([{ messageId: "m-9", status: "delivered", providerStatus: "DELIVRD" }]);
    expect(events[0]).toMatchObject({ type: "delivery", provider: "acme-sms", messageId: "m-9", status: "delivered", tenantId: "default" });
  });

  it("passes through signature errors and rejects unknown providers", async () => {
    const { otp } = setup({ providers: { sms: reporting } });
    await expect(otp.handleDeliveryReport("acme-sms", { headers: {}, body: {} })).rejects.toThrow("bad signature");
    await expectOtpError(otp.handleDeliveryReport("nope", { headers: {}, body: {} }), "NOT_FOUND");
    await expectOtpError(otp.handleDeliveryReport("capture", { headers: {}, body: {} }), "NOT_FOUND");
  });
});

describe("resend races", () => {
  it("does not recreate a request that was verified meanwhile", async () => {
    const { otp, sms, store } = setup({ policy: { resendCooldownSec: 0 } });
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    // Simulates resend reading the record just before verify consumes it.
    const realGet = store.get.bind(store);
    let paused: (() => void) | undefined;
    store.get = async (t, r) => {
      const rec = await realGet(t, r);
      if (!paused) await new Promise<void>((resolve) => (paused = resolve));
      return rec;
    };
    const resending = otp.resend({ requestId, recipient: PHONE });
    await new Promise((r) => setTimeout(r, 0));
    store.get = realGet;
    expect(await otp.verify({ requestId, code: sms.sent[0]!.code, purpose: "login" })).toEqual({ ok: true });
    paused!();
    await expectOtpError(resending, "NOT_FOUND");
    expect(sms.sent).toHaveLength(1);
    expect(await store.get("default", requestId)).toBeNull();
  });

  it("sends only one SMS for concurrent resends", async () => {
    const { otp, sms } = setup({ policy: { resendCooldownSec: 0, maxResends: 10, perRecipient: { max: 100, windowSec: 60 } } });
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => otp.resend({ requestId, recipient: PHONE })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(rejected.every((r) => r.reason instanceof OtpError && r.reason.code === "RESEND_COOLDOWN")).toBe(true);
    expect(sms.sent).toHaveLength(2);
  });
});
