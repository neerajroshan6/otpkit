import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { OtpMessage, OtpProvider } from "@otpkitjs/core";
import { memoryStore } from "@otpkitjs/store-memory";
import { hashApiKey, serverFromConfig, type ServerConfig } from "@otpkitjs/server";

const SECRET = "test-secret-that-is-at-least-32-bytes-long";
const KEY_A = "otpk_test_key_tenant_a";
const KEY_B = "otpk_test_key_tenant_b";
const auth = (key: string) => ({ authorization: `Bearer ${key}` });

let app: FastifyInstance;
let sent: OtpMessage[];

async function start(overrides: Partial<ServerConfig> = {}) {
  sent = [];
  const sms: OtpProvider = {
    name: "capture",
    async send(m) {
      sent.push(m);
      return { messageId: `m-${sent.length}` };
    },
    parseDeliveryReport({ headers, body, rawBody }) {
      if (headers["x-signature"] !== `sig:${String(rawBody)}`) throw new Error("bad signature");
      const b = body as { id: string; status: string };
      return [{ messageId: b.id, status: b.status === "DELIVRD" ? "delivered" : "failed" }];
    },
  };
  app = await serverFromConfig({
    otp: { store: memoryStore(), providers: { sms }, secret: SECRET, policy: { perIp: { max: 2, windowSec: 60 } } },
    apiKeys: [
      { id: "a", keyHash: hashApiKey(KEY_A), tenantId: "tenant-a" },
      { id: "b", keyHash: hashApiKey(KEY_B), tenantId: "tenant-b" },
    ],
    logger: false,
    ...overrides,
  });
  return app;
}

const send = (key = KEY_A, body: Record<string, unknown> = {}) =>
  app.inject({ method: "POST", url: "/v1/otp/send", headers: auth(key), payload: { recipient: "9000000001", channel: "sms", purpose: "login", ...body } });

afterEach(() => app?.close());

describe("auth", () => {
  it("rejects missing and wrong API keys", async () => {
    await start();
    expect((await app.inject({ method: "POST", url: "/v1/otp/send", payload: {} })).statusCode).toBe(401);
    expect((await send("otpk_wrong")).statusCode).toBe(401);
  });

  it("refuses to start without API keys", async () => {
    await expect(start({ apiKeys: [] })).rejects.toThrow(/API key/);
  });
});

describe("send / verify / resend", () => {
  it("runs the full flow", async () => {
    await start();
    const res = await send();
    expect(res.statusCode).toBe(201);
    const { requestId, messageId } = res.json();
    expect(messageId).toBe("m-1");

    const ok = await app.inject({ method: "POST", url: "/v1/otp/verify", headers: auth(KEY_A), payload: { requestId, code: sent[0]!.code, purpose: "login" } });
    expect(ok.json()).toEqual({ ok: true });
  });

  it("binds requests to the API key's tenant", async () => {
    await start();
    const { requestId } = (await send(KEY_A)).json();
    const res = await app.inject({ method: "POST", url: "/v1/otp/verify", headers: auth(KEY_B), payload: { requestId, code: sent[0]!.code, purpose: "login" } });
    expect(res.json()).toEqual({ ok: false, reason: "not_found" });
  });

  it("maps resend cooldown to 429 with Retry-After", async () => {
    await start();
    const { requestId } = (await send()).json();
    const res = await app.inject({ method: "POST", url: "/v1/otp/resend", headers: auth(KEY_A), payload: { requestId, recipient: "9000000001" } });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ error: "RESEND_COOLDOWN" });
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("applies per-IP limits using clientIp from the body", async () => {
    await start();
    expect((await send(KEY_A, { recipient: "9000000002", clientIp: "203.0.113.7" })).statusCode).toBe(201);
    expect((await send(KEY_A, { recipient: "9000000003", clientIp: "203.0.113.7" })).statusCode).toBe(201);
    const blocked = await send(KEY_A, { recipient: "9000000004", clientIp: "203.0.113.7" });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ error: "RATE_LIMITED" });
  });

  it("validates bodies and rejects unknown fields", async () => {
    await start();
    expect((await send(KEY_A, { purpose: "bad purpose!" })).statusCode).toBe(400);
    expect((await send(KEY_A, { tenantId: "tenant-b" })).statusCode).toBe(400);
    const bad = await app.inject({ method: "POST", url: "/v1/otp/send", headers: { ...auth(KEY_A), "content-type": "application/json" }, payload: "{not json" });
    expect(bad.statusCode).toBe(400);
  });

  it("passes reference into the message and validates it", async () => {
    await start({
      otp: { store: memoryStore(), providers: { sms: { name: "capture", async send(m) { sent.push(m); } } }, secret: SECRET, policy: { templates: { default: "Code {{code}} ref {{reference}}" } } },
    });
    expect((await send(KEY_A, { reference: "TXN-4F2A" })).statusCode).toBe(201);
    expect(sent[0]!.body).toBe(`Code ${sent[0]!.code} ref TXN-4F2A`);
    expect((await send(KEY_A, { recipient: "9000000005", reference: "x".repeat(31) })).statusCode).toBe(400);
    expect((await send(KEY_A, { recipient: "9000000006", reference: "a\nb" })).statusCode).toBe(400);
  });

  it("returns 400 for an unconfigured channel", async () => {
    await start();
    const res = await send(KEY_A, { channel: "email", recipient: "user@example.com" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "CHANNEL_NOT_CONFIGURED" });
  });
});

describe("delivery webhooks", () => {
  it("accepts a signed report and counts it in metrics", async () => {
    await start();
    const payload = JSON.stringify({ id: "m-1", status: "DELIVRD" });
    const res = await app.inject({ method: "POST", url: "/v1/webhooks/delivery/capture", headers: { "content-type": "application/json", "x-signature": `sig:${payload}` }, payload });
    expect(res.json()).toEqual({ received: 1 });
    expect((await app.inject({ method: "GET", url: "/metrics" })).body).toContain('otpkit_delivery_total{provider="capture",status="delivered"} 1');
  });

  it("accepts form-encoded reports", async () => {
    await start();
    const payload = "id=m-1&status=DELIVRD";
    const res = await app.inject({ method: "POST", url: "/v1/webhooks/delivery/capture", headers: { "content-type": "application/x-www-form-urlencoded", "x-signature": `sig:${payload}` }, payload });
    expect(res.json()).toEqual({ received: 1 });
  });

  it("rejects bad signatures with 401 and unknown providers with 404", async () => {
    await start();
    const bad = await app.inject({ method: "POST", url: "/v1/webhooks/delivery/capture", headers: { "x-signature": "forged" }, payload: { id: "m-1", status: "DELIVRD" } });
    expect(bad.statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/v1/webhooks/delivery/nope", payload: {} })).statusCode).toBe(404);
  });
});

describe("ops endpoints", () => {
  it("serves health, OpenAPI and metrics", async () => {
    await start();
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toEqual({ status: "ok" });
    const spec = (await app.inject({ method: "GET", url: "/openapi.json" })).json();
    expect(Object.keys(spec.paths).sort()).toEqual(["/health", "/v1/otp/resend", "/v1/otp/send", "/v1/otp/verify", "/v1/webhooks/delivery/{provider}"]);
    await send();
    expect((await app.inject({ method: "GET", url: "/metrics" })).body).toContain("otpkit_sent_total");
  });

  it("protects /metrics with a token when configured", async () => {
    await start({ metrics: { token: "metrics-secret" } });
    expect((await app.inject({ method: "GET", url: "/metrics" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/metrics", headers: auth("metrics-secret") })).statusCode).toBe(200);
  });

  it("never logs codes or recipients in responses or errors", async () => {
    await start();
    const res = await send();
    expect(res.body).not.toContain(sent[0]!.code);
    expect(res.body).not.toContain("9000000001");
  });
});
