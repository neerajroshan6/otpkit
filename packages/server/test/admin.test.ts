import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createFieldCipher, type OtpMessage, type OtpProvider } from "@otpkitjs/core";
import { memoryLogStore, memoryStore, type MemoryLogStore } from "@otpkitjs/store-memory";
import { hashApiKey, serverFromConfig, type ServerConfig } from "@otpkitjs/server";

const SECRET = "test-secret-that-is-at-least-32-bytes-long";
const KEY_A = "otpk_test_key_tenant_a";
const KEY_B = "otpk_test_key_tenant_b";
const ADMIN = "otpk_test_admin_all";
const ADMIN_A = "otpk_test_admin_tenant_a";
// Synthetic test numbers only.
const PHONE = "9000000001";
const auth = (key: string) => ({ authorization: `Bearer ${key}` });

let app: FastifyInstance;
let log: MemoryLogStore;

async function start(overrides: Partial<ServerConfig> = {}, allowReveal = true) {
  log = memoryLogStore();
  const sms: OtpProvider = { name: "capture", async send(_m: OtpMessage) {} };
  const cipher = createFieldCipher({ keys: { v1: randomBytes(32).toString("base64") }, currentKeyId: "v1", indexSecret: "index-secret-that-is-at-least-32-bytes" });
  app = await serverFromConfig({
    otp: { store: memoryStore(), providers: { sms }, secret: SECRET, requestLog: { store: log, cipher, allowReveal } },
    apiKeys: [
      { id: "a", keyHash: hashApiKey(KEY_A), tenantId: "tenant-a" },
      { id: "b", keyHash: hashApiKey(KEY_B), tenantId: "tenant-b" },
    ],
    adminKeys: [
      { id: "ops", keyHash: hashApiKey(ADMIN) },
      { id: "ops-a", keyHash: hashApiKey(ADMIN_A), tenantId: "tenant-a" },
    ],
    logger: false,
    ...overrides,
  });
  return app;
}

const send = (key: string, recipient = PHONE) =>
  app.inject({ method: "POST", url: "/v1/otp/send", headers: auth(key), payload: { recipient, channel: "sms", purpose: "login" } });
const list = (key: string, query = "") => app.inject({ method: "GET", url: `/admin/api/requests${query}`, headers: auth(key) });
const reveal = (key: string, id: string, reason = "Member reports no SMS received") =>
  app.inject({ method: "POST", url: `/admin/api/requests/${id}/reveal`, headers: auth(key), payload: { reason } });

afterEach(async () => {
  await app?.close();
});

describe("admin dashboard", () => {
  it("serves the page with a strict CSP and no caching, and keeps admin routes out of OpenAPI", async () => {
    await start();
    const page = await app.inject({ method: "GET", url: "/admin" });
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(page.body).toContain('<script src="/admin/app.js">');
    expect((await app.inject({ method: "GET", url: "/admin/app.js" })).headers["content-type"]).toContain("javascript");
    expect(JSON.stringify((await app.inject({ method: "GET", url: "/openapi.json" })).json())).not.toContain("/admin");
  });

  it("needs an admin key; API keys do not open it", async () => {
    await start();
    expect((await app.inject({ method: "GET", url: "/admin/api/requests" })).statusCode).toBe(401);
    expect((await list(KEY_A)).statusCode).toBe(401);
  });

  it("lists requests across tenants with masked recipients only", async () => {
    await start();
    await send(KEY_A);
    await send(KEY_B);
    const res = await list(ADMIN);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = res.json();
    expect(body).toMatchObject({ total: 2, tenantLocked: false, summary: { sent: 2 } });
    expect(body.entries[0]).toMatchObject({ recipientMasked: "******0001", canReveal: true });
    expect(res.body).not.toContain(PHONE);
    expect(res.body).not.toContain("recipientEnc");
  });

  it("pins a tenant-scoped admin key to its tenant", async () => {
    await start();
    await send(KEY_A);
    await send(KEY_B);
    const own = (await list(ADMIN_A)).json();
    expect(own).toMatchObject({ total: 1, tenantLocked: true });
    expect(own.entries[0].tenantId).toBe("tenant-a");
    expect((await list(ADMIN_A, "?tenantId=tenant-b")).statusCode).toBe(403);
  });

  it("reveals with a reason, audits it, and hides other tenants from a pinned key", async () => {
    await start();
    await send(KEY_B);
    const [entry] = (await list(ADMIN)).json().entries;
    expect((await reveal(ADMIN_A, entry.id)).statusCode).toBe(404);
    const res = await reveal(ADMIN, entry.id);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json()).toEqual({ recipient: PHONE });
    expect(log.reveals).toEqual([expect.objectContaining({ logId: entry.id, revealedBy: "admin-key:ops", reason: "Member reports no SMS received" })]);
  });

  it("validates reveal input and refuses when reveal is off", async () => {
    await start();
    await send(KEY_A);
    const [entry] = (await list(ADMIN)).json().entries;
    expect((await reveal(ADMIN, entry.id, "short")).statusCode).toBe(400);
    expect((await reveal(ADMIN, "not-a-uuid")).statusCode).toBe(400);
    await app.close();
    await start({}, false);
    await send(KEY_A);
    const [hidden] = (await list(ADMIN)).json().entries;
    expect(hidden.canReveal).toBe(false);
    expect((await reveal(ADMIN, hidden.id)).statusCode).toBe(500);
  });

  it("validates list filters", async () => {
    await start();
    expect((await list(ADMIN, "?status=pending")).statusCode).toBe(400);
    expect((await list(ADMIN, "?pageSize=101")).statusCode).toBe(400);
    expect((await list(ADMIN, "?from=2000&to=1000")).statusCode).toBe(400);
  });

  it("is absent without admin keys, and refuses admin keys that reuse an API key", async () => {
    await start({ adminKeys: [] });
    expect((await app.inject({ method: "GET", url: "/admin" })).statusCode).toBe(404);
    await app.close();
    await expect(start({ adminKeys: [{ id: "dup", keyHash: hashApiKey(KEY_A) }] })).rejects.toThrow("admin keys must differ");
  });

  it("refuses admin keys without a request log", async () => {
    await expect(
      serverFromConfig({
        otp: { store: memoryStore(), providers: {}, secret: SECRET },
        apiKeys: [{ id: "a", keyHash: hashApiKey(KEY_A) }],
        adminKeys: [{ id: "ops", keyHash: hashApiKey(ADMIN) }],
        logger: false,
      }),
    ).rejects.toThrow("adminKeys needs otp.requestLog");
  });
});
