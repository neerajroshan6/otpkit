import { describe, expect, it } from "vitest";
import {
  TRAI_TEMPLATES,
  checkTraiTemplate,
  createOtpService,
  OtpError,
  type Logger,
  type OtpMessage,
  type OtpPolicy,
  type OtpProvider,
} from "@otpkitjs/core";
import { memoryStore } from "@otpkitjs/store-memory";

const SECRET = "test-secret-that-is-at-least-32-bytes-long";
// Synthetic test numbers only.
const PHONE = "9000000001";

function capture(): OtpProvider & { sent: OtpMessage[] } {
  const sent: OtpMessage[] = [];
  return { name: "capture", sent, async send(m) { sent.push(m); } };
}

function recordingLogger(): Logger & { warnings: Array<[string, Record<string, unknown> | undefined]> } {
  const warnings: Array<[string, Record<string, unknown> | undefined]> = [];
  return { warnings, info() {}, error() {}, warn(message, meta) { warnings.push([message, meta]); } };
}

let clock = 1_700_000_000_000;
const now = () => clock;

function setup(policy: Partial<OtpPolicy>, logger?: Logger) {
  const sms = capture();
  const otp = createOtpService({ store: memoryStore({ now }), providers: { sms }, secret: SECRET, now, policy, ...(logger ? { logger } : {}) });
  return { otp, sms };
}

async function expectOtpError(p: Promise<unknown>, code: string, message?: RegExp) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof OtpError && e.code === code && (!message || message.test(e.message)));
}

const base = { purpose: "login", purposeLabel: "account login", brand: "ExampleCo", ttlMin: 5 } as const;

describe("checkTraiTemplate", () => {
  it("passes the bundled service and transaction layouts", () => {
    expect(checkTraiTemplate({ ...base, kind: "service", template: TRAI_TEMPLATES.service })).toEqual([]);
    expect(checkTraiTemplate({ ...base, kind: "transaction", template: TRAI_TEMPLATES.transaction })).toEqual([]);
  });

  it("lists every missing item for a bare 'Your OTP is' text", () => {
    expect(checkTraiTemplate({ ...base, kind: "transaction", template: "Your OTP is {{code}}" })).toEqual([
      "text does not name the brand",
      "text does not state the purpose",
      "text does not state the validity in minutes",
      'text has no "do not share" advisory',
      "transaction text does not carry the reference",
    ]);
  });

  it("flags a missing brand and a generic purpose", () => {
    const issues = checkTraiTemplate({ purpose: "verification", ttlMin: 5, kind: "service", template: TRAI_TEMPLATES.service });
    expect(issues).toContain("brand is not set");
    expect(issues).toContain('purpose "verification" is generic; name what the OTP is for');
  });

  it("accepts literal brand and purpose text and function templates", () => {
    const literal = "ExampleCo: Your account login OTP is {{code}}. Valid for {{ttlMin}} min. Never share it.";
    expect(checkTraiTemplate({ ...base, kind: "service", template: literal })).toEqual([]);
    const fn = (c: { brand: string; purposeLabel: string; code: string; ttlMin: number }) =>
      `${c.brand}: ${c.purposeLabel} OTP ${c.code}, valid ${c.ttlMin} minutes. Do not share.`;
    expect(checkTraiTemplate({ ...base, kind: "service", template: fn })).toEqual([]);
  });
});

describe("TRAI policy on send", () => {
  const compliant: Partial<OtpPolicy> = {
    brand: "ExampleCo",
    purposeLabels: { payment: "payment confirmation" },
    templates: { default: TRAI_TEMPLATES.transaction },
    trai: { mode: "strict", kind: "transaction" },
  };

  it("renders brand, purpose label and reference into the message", async () => {
    const { otp, sms } = setup(compliant);
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "payment", reference: "TXN-4F2A" });
    const { body, code } = sms.sent[0]!;
    expect(body).toBe(`ExampleCo: Your payment confirmation OTP is ${code}. Ref: TXN-4F2A. This OTP is valid for 5 minutes. Do not share this OTP with anyone.`);
  });

  it("strict mode refuses a non-compliant template before saving or sending", async () => {
    const { otp, sms } = setup({ ...compliant, templates: { default: "Your OTP is {{code}}" } });
    await expectOtpError(otp.send({ recipient: PHONE, channel: "sms", purpose: "payment", reference: "TXN-1" }), "INVALID_CONFIG", /TRAI/);
    expect(sms.sent).toHaveLength(0);
  });

  it("strict mode needs a reference for a transaction OTP", async () => {
    const { otp, sms } = setup(compliant);
    await expectOtpError(otp.send({ recipient: PHONE, channel: "sms", purpose: "payment" }), "INVALID_INPUT", /reference/);
    expect(sms.sent).toHaveLength(0);
  });

  it("strict mode checks resends with the reference passed again", async () => {
    const { otp, sms } = setup(compliant);
    const { requestId } = await otp.send({ recipient: PHONE, channel: "sms", purpose: "payment", reference: "TXN-1" });
    clock += 31_000;
    await expectOtpError(otp.resend({ requestId, recipient: PHONE }), "INVALID_INPUT", /reference/);
    await otp.resend({ requestId, recipient: PHONE, reference: "TXN-1" });
    expect(sms.sent[1]!.body).toContain("Ref: TXN-1.");
  });

  it("warn mode sends and logs each problem once", async () => {
    const logger = recordingLogger();
    const { otp, sms } = setup({ ...compliant, templates: { default: "Your OTP is {{code}}" }, trai: { mode: "warn", kind: "service" } }, logger);
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "payment" });
    await otp.send({ recipient: "9000000002", channel: "sms", purpose: "payment" });
    expect(sms.sent).toHaveLength(2);
    expect(logger.warnings).toHaveLength(1);
    expect(logger.warnings[0]![0]).toBe("otp template fails the TRAI OTP format");
  });

  it("leaves policies without trai unchecked", async () => {
    const { otp, sms } = setup({ templates: { default: "Your OTP is {{code}}" } });
    await otp.send({ recipient: PHONE, channel: "sms", purpose: "login" });
    expect(sms.sent).toHaveLength(1);
  });

  it("rejects an invalid trai policy", () => {
    expect(() => setup({ trai: { mode: "loud", kind: "service" } as never })).toThrow(OtpError);
  });

  it.each(["", "x".repeat(31), "line\nbreak"])("rejects reference %j", async (reference) => {
    const { otp } = setup({});
    await expectOtpError(otp.send({ recipient: PHONE, channel: "sms", purpose: "login", reference }), "INVALID_INPUT");
  });
});
