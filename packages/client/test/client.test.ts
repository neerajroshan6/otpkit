import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { OtpMessage } from "@otpkitjs/core";
import { memoryStore } from "@otpkitjs/store-memory";
import { hashApiKey, serverFromConfig } from "@otpkitjs/server";
import { createOtpClient, OtpClientError } from "@otpkitjs/client";

const KEY = "otpk_client_test_key";
let app: FastifyInstance;
let baseUrl: string;
const sent: OtpMessage[] = [];

// End-to-end against a real server on a random local port.
beforeAll(async () => {
  app = await serverFromConfig({
    otp: { store: memoryStore(), providers: { sms: { name: "capture", async send(m) { sent.push(m); } } }, secret: "test-secret-that-is-at-least-32-bytes-long" },
    apiKeys: [{ id: "test", keyHash: hashApiKey(KEY) }],
    logger: false,
  });
  baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
});
afterAll(() => app.close());

describe("createOtpClient", () => {
  it("sends and verifies over HTTP", async () => {
    const client = createOtpClient({ baseUrl: `${baseUrl}/`, apiKey: KEY });
    const { requestId } = await client.send({ recipient: "9000000001", channel: "sms", purpose: "login" });
    expect(await client.verify({ requestId, code: sent.at(-1)!.code, purpose: "login" })).toEqual({ ok: true });
  });

  it("raises typed errors with retryAfterSec", async () => {
    const client = createOtpClient({ baseUrl, apiKey: KEY });
    const { requestId } = await client.send({ recipient: "9000000002", channel: "sms", purpose: "login" });
    const err = await client.resend({ requestId, recipient: "9000000002" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OtpClientError);
    expect(err).toMatchObject({ status: 429, code: "RESEND_COOLDOWN" });
    expect((err as OtpClientError).retryAfterSec).toBeGreaterThan(0);
  });

  it("reports a wrong key as UNAUTHORIZED", async () => {
    const client = createOtpClient({ baseUrl, apiKey: "otpk_wrong" });
    await expect(client.send({ recipient: "9000000003", channel: "sms", purpose: "login" })).rejects.toMatchObject({ status: 401, code: "UNAUTHORIZED" });
  });

  it("reports timeouts and network errors", async () => {
    const hang: typeof fetch = (_url, init) => new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    await expect(createOtpClient({ baseUrl, apiKey: KEY, fetch: hang, timeoutMs: 20 }).verify({ requestId: "r", code: "1", purpose: "login" })).rejects.toMatchObject({ code: "TIMEOUT" });
    await expect(createOtpClient({ baseUrl: "http://127.0.0.1:1", apiKey: KEY }).verify({ requestId: "r", code: "1", purpose: "login" })).rejects.toMatchObject({ code: "NETWORK" });
  });

  it("refuses to run in a browser or React Native unless allowed", () => {
    vi.stubGlobal("navigator", { product: "ReactNative" });
    try {
      expect(() => createOtpClient({ baseUrl, apiKey: KEY })).toThrow(/must run on a server/);
      expect(() => createOtpClient({ baseUrl, apiKey: KEY, dangerouslyAllowBrowser: true })).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
