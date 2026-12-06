import { describe, expect, it } from "vitest";
import { createOtpService, type OtpMessage, type OtpProvider } from "@otpkitjs/core";
import { memoryStore } from "@otpkitjs/store-memory";
import { prometheusMetrics } from "@otpkitjs/metrics-prometheus";

const SECRET = "test-secret-that-is-at-least-32-bytes-long";

describe("prometheusMetrics", () => {
  it("counts sends, verifies, failures and rate limits", async () => {
    const metrics = prometheusMetrics();
    const sent: OtpMessage[] = [];
    const sms: OtpProvider = { name: "capture", async send(m) { sent.push(m); } };
    const broken: OtpProvider = { name: "broken", async send() { throw new Error("down"); } };
    const otp = createOtpService({
      store: memoryStore(),
      providers: { sms: [broken, sms] },
      secret: SECRET,
      policy: { perRecipient: { max: 1, windowSec: 60 } },
      onEvent: metrics.onEvent,
    });

    const { requestId } = await otp.send({ recipient: "9000000001", channel: "sms", purpose: "login" });
    await otp.verify({ requestId, code: sent[0]!.code === "000000" ? "111111" : "000000", purpose: "login" });
    await otp.verify({ requestId, code: sent[0]!.code, purpose: "login" });
    await otp.verify({ requestId, code: sent[0]!.code, purpose: "login" });
    await expect(otp.send({ recipient: "9000000001", channel: "sms", purpose: "login" })).rejects.toThrow();

    const text = await metrics.registry.metrics();
    expect(text).toContain('otpkit_sent_total{channel="sms",purpose="login",provider="capture",resend="false"} 1');
    expect(text).toContain('otpkit_provider_failures_total{channel="sms",provider="broken"} 1');
    expect(text).toContain('otpkit_verify_total{result="invalid",purpose="login"} 1');
    expect(text).toContain('otpkit_verify_total{result="ok",purpose="login"} 1');
    expect(text).toContain('otpkit_verify_total{result="not_found",purpose="unknown"} 1');
    expect(text).toContain('otpkit_rate_limited_total{purpose="login",scope="recipient"} 1');
    expect(text).not.toContain("tenant=");
  });

  it("adds a tenant label when enabled", async () => {
    const metrics = prometheusMetrics({ tenantLabel: true, prefix: "app_otp_" });
    metrics.onEvent({ type: "delivery", tenantId: "acme", at: 0, provider: "p", messageId: "m", status: "delivered" });
    expect(await metrics.registry.metrics()).toContain('app_otp_delivery_total{tenant="acme",provider="p",status="delivered"} 1');
  });
});
