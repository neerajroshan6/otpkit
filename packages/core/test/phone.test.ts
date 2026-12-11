import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFieldCipher, createOtpService, normalizePhone, OtpError, type OtpMessage, type OtpProvider } from "@otpkitjs/core";
import { memoryLogStore, memoryStore } from "@otpkitjs/store-memory";

const SECRET = "test-secret-that-is-at-least-32-bytes-long";
const INDIA = { countryCode: "91", nationalLength: 10 };
// Synthetic test numbers only.
const E164 = "+919000000001";

function capture(): OtpProvider & { sent: OtpMessage[] } {
  const sent: OtpMessage[] = [];
  return { name: "capture", sent, async send(m) { sent.push(m); } };
}

async function expectOtpError(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof OtpError && e.code === code);
}

describe("normalizePhone", () => {
  it.each([
    "9000000001",
    "09000000001",
    "919000000001",
    "+919000000001",
    "00919000000001",
    " +91 90000 00001 ",
    "+91-90000-00001",
    "(+91) 90000.00001",
    "+91 (0) 9000000001",
  ])("turns %j into E.164", (input) => {
    expect(normalizePhone(input, INDIA)).toBe(E164);
  });

  it("keeps a number from another country in + form", () => {
    expect(normalizePhone("+44 7700 900123", INDIA)).toBe("+447700900123");
    expect(normalizePhone("0014155550100", INDIA)).toBe("+14155550100");
  });

  it.each(["12345", "abcdefghij", "+9190000000012", "91900000001", "+0919000000001", "9000000001x", "+1234567890123456"])(
    "rejects %j",
    (input) => {
      expect(() => normalizePhone(input, INDIA)).toThrow(OtpError);
    },
  );

  it("rejects an invalid phone policy", () => {
    const service = (phone: unknown) => createOtpService({ store: memoryStore(), providers: {}, secret: SECRET, policy: { phone: phone as never } });
    expect(() => service({ countryCode: "+91", nationalLength: 10 })).toThrow(/countryCode/);
    expect(() => service({ countryCode: "0", nationalLength: 10 })).toThrow(/countryCode/);
    expect(() => service({ countryCode: "91", nationalLength: 3 })).toThrow(/nationalLength/);
    expect(() => service({ countryCode: "91", nationalLength: 14 })).toThrow(/nationalLength/);
  });
});

describe("phone policy in the service", () => {
  function setup(phone = true) {
    const sms = capture();
    const log = memoryLogStore();
    const cipher = createFieldCipher({ keys: { v1: randomBytes(32).toString("base64") }, currentKeyId: "v1", indexSecret: "index-secret-that-is-at-least-32-bytes" });
    const otp = createOtpService({
      store: memoryStore(),
      providers: { sms },
      secret: SECRET,
      policy: { perRecipient: { max: 2, windowSec: 3600 }, ...(phone ? { phone: INDIA } : {}) },
      requestLog: { store: log, cipher },
    });
    return { otp, sms };
  }
  const send = (otp: ReturnType<typeof setup>["otp"], recipient: string) => otp.send({ recipient, channel: "sms", purpose: "login" });

  it("counts every format of one number against one rate limit", async () => {
    const { otp } = setup();
    await send(otp, "9000000001");
    await send(otp, "+91 90000 00001");
    await expectOtpError(send(otp, "09000000001"), "RATE_LIMITED");
    await expectOtpError(send(otp, "919000000001"), "RATE_LIMITED");
  });

  it("leaves recipients as typed when the phone policy is off", async () => {
    const { otp, sms } = setup(false);
    await send(otp, "9000000001");
    await send(otp, "+919000000001");
    await send(otp, "09000000001");
    expect(sms.sent.map((m) => m.to)).toEqual(["9000000001", "+919000000001", "09000000001"]);
  });

  it("sends to the E.164 form and refuses an invalid number before sending", async () => {
    const { otp, sms } = setup();
    await send(otp, "09000000001");
    expect(sms.sent[0]!.to).toBe(E164);
    await expectOtpError(send(otp, "12345"), "INVALID_INPUT");
    expect(sms.sent).toHaveLength(1);
  });

  it("resends when the caller passes the number in another format", async () => {
    const { otp, sms } = setup();
    const { requestId } = await send(otp, "9000000001");
    // The cooldown proves the recipient matched; a mismatch would be NOT_FOUND.
    await expectOtpError(otp.resend({ requestId, recipient: "+91 90000 00001" }), "RESEND_COOLDOWN");
    await expectOtpError(otp.resend({ requestId, recipient: "+91 90000 00002" }), "NOT_FOUND");
    expect(sms.sent).toHaveLength(1);
  });

  it("finds request log entries whichever format the search uses", async () => {
    const { otp } = setup();
    await send(otp, "9000000001");
    for (const recipient of ["9000000001", "+919000000001", "090000 00001"]) {
      const page = await otp.listRequests({ recipient });
      expect(page.total).toBe(1);
      expect(page.entries[0]!.recipientMasked).toBe("*********0001");
    }
  });
});
