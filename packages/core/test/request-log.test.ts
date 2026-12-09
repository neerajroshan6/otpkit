import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createFieldCipher,
  createOtpService,
  OtpError,
  type Logger,
  type OtpLogStore,
  type OtpMessage,
  type OtpProvider,
  type RequestLogConfig,
} from "@otpkitjs/core";
import { memoryLogStore, memoryStore } from "@otpkitjs/store-memory";

const SECRET = "test-secret-that-is-at-least-32-bytes-long";
// Synthetic test numbers only.
const PHONE = "9000000001";
const OTHER = "9000000002";
const MASKED = "******0001";

const cipher = createFieldCipher({ keys: { v1: randomBytes(32).toString("base64") }, currentKeyId: "v1", indexSecret: "index-secret-that-is-at-least-32-bytes" });

function capture(): OtpProvider & { sent: OtpMessage[]; fail: boolean } {
  const p = { name: "capture", sent: [] as OtpMessage[], fail: false, async send(m: OtpMessage) { if (p.fail) throw new Error("gateway down"); p.sent.push(m); } };
  return p;
}

function errors(): Logger & { errors: string[] } {
  const list: string[] = [];
  return { errors: list, info() {}, warn() {}, error(message) { list.push(message); } };
}

function setup(requestLog: Partial<RequestLogConfig> = {}, logger?: Logger) {
  let clock = 1_800_000_000_000;
  const now = () => clock;
  const sms = capture();
  const log = memoryLogStore();
  const otp = createOtpService({
    store: memoryStore({ now }),
    providers: { sms },
    secret: SECRET,
    now,
    policy: { perRecipient: { max: 2, windowSec: 3600 } },
    requestLog: { store: log, ...requestLog },
    ...(logger ? { logger } : {}),
  });
  const advance = (sec: number) => (clock += sec * 1000);
  const lastCode = () => sms.sent[sms.sent.length - 1]!.code;
  return { otp, sms, log, advance, lastCode, now };
}

async function expectOtpError(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof OtpError && e.code === code);
}

describe("request log hooks", () => {
  it("records a send, a resend and a verify with masked recipient and reference", async () => {
    const { otp, advance, lastCode } = setup();
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login", reference: "TXN-1" });
    advance(31);
    await otp.resend({ requestId, recipient: PHONE });
    await otp.verify({ requestId, code: lastCode(), purpose: "login" });
    const { entries } = await otp.listRequests();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ requestId, recipientMasked: MASKED, reference: "TXN-1", status: "verified", sendCount: 2, wrongAttempts: 0, canReveal: false });
    expect(JSON.stringify(entries)).not.toContain(PHONE);
  });

  it("counts wrong codes and marks the lock", async () => {
    const { otp } = setup();
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    for (let i = 0; i < 5; i++) await otp.verify({ requestId, code: "abcdef", purpose: "login" });
    const [entry] = (await otp.listRequests()).entries;
    expect(entry).toMatchObject({ status: "locked", wrongAttempts: 5, lastReason: "too_many_attempts" });
  });

  it("records one blocked entry per recipient per window", async () => {
    const { otp } = setup();
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    for (let i = 0; i < 3; i++) await expectOtpError(otp.send({ recipient: PHONE, channel: "sms", purpose: "login" }), "RATE_LIMITED");
    const page = await otp.listRequests({ status: "blocked" });
    expect(page.total).toBe(1);
    expect(page.entries[0]).toMatchObject({ requestId: null, sendCount: 0, lastReason: "rate_limited" });
  });

  it("records a provider failure and a refused resend", async () => {
    const { otp, sms } = setup();
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    await expectOtpError(otp.resend({ requestId, recipient: PHONE }), "RESEND_COOLDOWN");
    expect((await otp.listRequests()).entries[0]).toMatchObject({ status: "sent", lastReason: "resend_cooldown" });
    sms.fail = true;
    await expectOtpError(otp.send({ recipient: OTHER, channel: "sms", purpose: "login" }), "PROVIDER_FAILED");
    expect((await otp.listRequests({ status: "send_failed" })).entries[0]).toMatchObject({ sendCount: 0, lastReason: "provider_failed" });
  });

  it("keeps the OTP flow working when the log store fails", async () => {
    const failing: OtpLogStore = { ...memoryLogStore(), append: async () => { throw new Error("db down"); } };
    const logger = errors();
    const { otp, lastCode } = setup({ store: failing }, logger);
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    expect(await otp.verify({ requestId, code: lastCode(), purpose: "login" })).toEqual({ ok: true });
    expect(logger.errors).toContain("otp request log write failed");
  });

  it("refuses list, reveal and purge without a request log", async () => {
    const otp = createOtpService({ store: memoryStore(), providers: { sms: capture() }, secret: SECRET });
    await expectOtpError(otp.listRequests(), "INVALID_CONFIG");
    await expectOtpError(otp.revealRecipient({ id: "x", reason: "Member reports no SMS", revealedBy: "admin" }), "INVALID_CONFIG");
    await expectOtpError(otp.purgeRequestLog(), "INVALID_CONFIG");
  });
});

describe("listRequests", () => {
  it("filters, pages and derives expired", async () => {
    const { otp, advance } = setup();
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    advance(1);
    await otp.send({ recipient: OTHER, channel: "sms", purpose: "payment" });
    advance(301);
    const page = await otp.listRequests({ pageSize: 1 });
    expect(page).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(page.entries[0]!.purpose).toBe("payment");
    expect(page.summary).toMatchObject({ expired: 2, sent: 0 });
    expect((await otp.listRequests({ purpose: "login" })).total).toBe(1);
  });

  it("matches a recipient by mask without a cipher and exactly with one", async () => {
    const plain = setup();
    await plain.otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    await plain.otp.send({ recipient: "8000000001", channel: "sms", purpose: "login" });
    expect((await plain.otp.listRequests({ recipient: PHONE })).total).toBe(2);

    const enc = setup({ cipher });
    await enc.otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    await enc.otp.send({ recipient: "8000000001", channel: "sms", purpose: "login" });
    expect((await enc.otp.listRequests({ recipient: PHONE })).total).toBe(1);
  });

  it.each([
    [{ from: 2, to: 1 }],
    [{ page: 0 }],
    [{ pageSize: 101 }],
    [{ status: "pending" as never }],
  ])("rejects %j", async (query) => {
    await expectOtpError(setup().otp.listRequests(query), "INVALID_INPUT");
  });
});

describe("revealRecipient", () => {
  it("decrypts after writing the audit entry", async () => {
    const { otp, log } = setup({ cipher, allowReveal: true });
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    const [entry] = (await otp.listRequests()).entries;
    expect(entry!.canReveal).toBe(true);
    expect(await otp.revealRecipient({ id: entry!.id, reason: "  Member reports no SMS  ", revealedBy: "admin-1" })).toBe(PHONE);
    expect(log.reveals).toEqual([expect.objectContaining({ logId: entry!.id, revealedBy: "admin-1", reason: "Member reports no SMS" })]);
  });

  it("returns nothing when the audit write fails", async () => {
    const store = memoryLogStore();
    const { otp } = setup({ cipher, allowReveal: true, store: { ...store, appendReveal: async () => { throw new Error("db down"); } } });
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    const [entry] = (await otp.listRequests()).entries;
    await expect(otp.revealRecipient({ id: entry!.id, reason: "Member reports no SMS", revealedBy: "admin-1" })).rejects.toThrow("db down");
  });

  it("is off unless allowed, and needs a cipher to be allowed", async () => {
    const { otp } = setup({ cipher });
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    const [entry] = (await otp.listRequests()).entries;
    expect(entry!.canReveal).toBe(false);
    await expectOtpError(otp.revealRecipient({ id: entry!.id, reason: "Member reports no SMS", revealedBy: "admin-1" }), "INVALID_CONFIG");
    expect(() => setup({ allowReveal: true })).toThrow(OtpError);
  });

  it("hides entries of other tenants from a tenant-scoped reveal", async () => {
    const { otp } = setup({ cipher, allowReveal: true });
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login", tenantId: "t1" });
    const [entry] = (await otp.listRequests()).entries;
    await expectOtpError(otp.revealRecipient({ id: entry!.id, reason: "Member reports no SMS", revealedBy: "admin-1", tenantId: "t2" }), "NOT_FOUND");
    expect(await otp.revealRecipient({ id: entry!.id, reason: "Member reports no SMS", revealedBy: "admin-1", tenantId: "t1" })).toBe(PHONE);
  });

  it("validates the reason, the admin and the entry", async () => {
    const { otp } = setup({ cipher, allowReveal: true });
    await expectOtpError(otp.revealRecipient({ id: "x", reason: "short", revealedBy: "admin-1" }), "INVALID_INPUT");
    await expectOtpError(otp.revealRecipient({ id: "x", reason: "Member reports no SMS", revealedBy: " " }), "INVALID_INPUT");
    await expectOtpError(otp.revealRecipient({ id: "x", reason: "Member reports no SMS", revealedBy: "admin-1" }), "NOT_FOUND");
  });
});

describe("purgeRequestLog", () => {
  it("deletes entries older than the retention", async () => {
    const { otp, advance } = setup({ retentionDays: 1 });
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    advance(86_401);
    await otp.send({ recipient: OTHER, channel: "sms", purpose: "login" });
    expect(await otp.purgeRequestLog()).toBe(1);
    expect((await otp.listRequests({ from: 0 })).total).toBe(1);
  });

  it("rejects a bad retention", () => {
    expect(() => setup({ retentionDays: 0 })).toThrow(OtpError);
  });
});
