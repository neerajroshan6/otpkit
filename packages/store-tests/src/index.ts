import { describe, expect, it } from "vitest";
import type { OtpRecord, OtpStore } from "@otpkitjs/core";

export interface StoreContractOptions {
  /** Runs before each test; return a store with no leftover data. */
  create: () => OtpStore | Promise<OtpStore>;
  /** Runs after each test, e.g. to close connections. */
  teardown?: (store: OtpStore) => void | Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seq = 0;

function record(overrides: Partial<OtpRecord> = {}): OtpRecord {
  const t = Date.now();
  seq += 1;
  return {
    tenantId: "t1",
    requestId: `req-${process.pid}-${t}-${seq}`,
    purpose: "login",
    channel: "sms",
    recipientHash: "a".repeat(64),
    codeHash: "b".repeat(64),
    attempts: 0,
    resendCount: 0,
    createdAt: t,
    lastSentAt: t,
    expiresAt: t + 60_000,
    ...overrides,
  };
}

/** Checks the guarantees `otpkit` relies on. Every store adapter must pass it. */
export function runStoreContract(name: string, options: StoreContractOptions): void {
  async function withStore(fn: (store: OtpStore) => Promise<void>) {
    const store = await options.create();
    try {
      await fn(store);
    } finally {
      await options.teardown?.(store);
    }
  }

  describe(`OtpStore contract: ${name}`, () => {
    it("saves and reads back a record", () =>
      withStore(async (store) => {
        const r = record();
        await store.save(r, 60);
        expect(await store.get(r.tenantId, r.requestId)).toEqual(r);
      }));

    it("returns null for an unknown record", () =>
      withStore(async (store) => {
        expect(await store.get("t1", "missing")).toBeNull();
        expect(await store.incrementAttempts("t1", "missing")).toBeNull();
        expect(await store.consume("t1", "missing")).toBe(false);
      }));

    it("isolates tenants", () =>
      withStore(async (store) => {
        const r = record();
        await store.save(r, 60);
        expect(await store.get("other-tenant", r.requestId)).toBeNull();
        expect(await store.consume("other-tenant", r.requestId)).toBe(false);
      }));

    it("replaces a record on save", () =>
      withStore(async (store) => {
        const r = record();
        await store.save(r, 60);
        await store.save({ ...r, codeHash: "c".repeat(64), resendCount: 1 }, 60);
        expect(await store.get(r.tenantId, r.requestId)).toMatchObject({ codeHash: "c".repeat(64), resendCount: 1 });
      }));

    it("expires a record after its TTL", () =>
      withStore(async (store) => {
        const r = record();
        await store.save(r, 1);
        await sleep(1_100);
        expect(await store.get(r.tenantId, r.requestId)).toBeNull();
      }), 5_000);

    it("increments attempts atomically under concurrency", () =>
      withStore(async (store) => {
        const r = record();
        await store.save(r, 60);
        const counts = await Promise.all(Array.from({ length: 20 }, () => store.incrementAttempts(r.tenantId, r.requestId)));
        expect([...counts].sort((a, b) => a! - b!)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
        expect((await store.get(r.tenantId, r.requestId))?.attempts).toBe(20);
      }));

    it("lets exactly one concurrent caller consume a record", () =>
      withStore(async (store) => {
        const r = record();
        await store.save(r, 60);
        const results = await Promise.all(Array.from({ length: 10 }, () => store.consume(r.tenantId, r.requestId)));
        expect(results.filter(Boolean)).toHaveLength(1);
        expect(await store.get(r.tenantId, r.requestId)).toBeNull();
      }));

    it("replaces a record only when resendCount matches", () =>
      withStore(async (store) => {
        const r = record({ resendCount: 2 });
        await store.save(r, 60);
        expect(await store.replace({ ...r, resendCount: 3, codeHash: "c".repeat(64) }, 60, 1)).toBe(false);
        expect((await store.get(r.tenantId, r.requestId))?.resendCount).toBe(2);
        expect(await store.replace({ ...r, resendCount: 3, codeHash: "c".repeat(64), attempts: 0 }, 60, 2)).toBe(true);
        expect(await store.get(r.tenantId, r.requestId)).toMatchObject({ resendCount: 3, codeHash: "c".repeat(64) });
      }));

    it("never recreates a consumed or missing record on replace", () =>
      withStore(async (store) => {
        const r = record();
        expect(await store.replace({ ...r, resendCount: 1 }, 60, 0)).toBe(false);
        await store.save(r, 60);
        await store.consume(r.tenantId, r.requestId);
        expect(await store.replace({ ...r, resendCount: 1 }, 60, 0)).toBe(false);
        expect(await store.get(r.tenantId, r.requestId)).toBeNull();
      }));

    it("lets exactly one concurrent replace win", () =>
      withStore(async (store) => {
        const r = record();
        await store.save(r, 60);
        const results = await Promise.all(
          Array.from({ length: 10 }, (_, i) => store.replace({ ...r, resendCount: 1, codeHash: String(i).repeat(64) }, 60, 0)),
        );
        expect(results.filter(Boolean)).toHaveLength(1);
        expect((await store.get(r.tenantId, r.requestId))?.resendCount).toBe(1);
      }));

    it("resets the TTL on replace", () =>
      withStore(async (store) => {
        const r = record();
        await store.save(r, 1);
        expect(await store.replace({ ...r, resendCount: 1 }, 60, 0)).toBe(true);
        await sleep(1_100);
        expect(await store.get(r.tenantId, r.requestId)).not.toBeNull();
      }), 5_000);

    it("counts hits within a window and resets after it", () =>
      withStore(async (store) => {
        const key = `rl:t1:test:${Date.now()}-${++seq}`;
        const counts = await Promise.all(Array.from({ length: 5 }, () => store.hit(key, 1)));
        expect([...counts].sort()).toEqual([1, 2, 3, 4, 5]);
        await sleep(1_100);
        expect(await store.hit(key, 1)).toBe(1);
      }), 5_000);
  });
}
export { runLogStoreContract, type LogStoreContractOptions } from "./log.js";
