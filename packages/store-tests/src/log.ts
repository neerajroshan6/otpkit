import { describe, expect, it } from "vitest";
import type { OtpLogEntry, OtpLogFilter, OtpLogStore } from "@otpkitjs/core";

export interface LogStoreContractOptions {
  /** Runs before each test; return a store with no leftover data. */
  create: () => OtpLogStore | Promise<OtpLogStore>;
  /** Runs after each test, e.g. to clear tables. */
  teardown?: (store: OtpLogStore) => void | Promise<void>;
}

const T0 = 1_800_000_000_000;
let seq = 0;

function entry(overrides: Partial<OtpLogEntry> = {}): OtpLogEntry {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    tenantId: "t1",
    requestId: `req-${seq}`,
    purpose: "login",
    channel: "sms",
    recipientMasked: "******0001",
    recipientEnc: null,
    recipientIndex: null,
    reference: null,
    status: "sent",
    sendCount: 1,
    wrongAttempts: 0,
    lastReason: null,
    createdAt: T0,
    lastSentAt: T0,
    expiresAt: T0 + 300_000,
    verifiedAt: null,
    ...overrides,
  };
}

const filter = (overrides: Partial<OtpLogFilter> = {}): OtpLogFilter => ({ from: T0 - 3_600_000, to: T0 + 3_600_000, now: T0, ...overrides });

/** Checks the behaviour `listRequests` and `revealRecipient` rely on. Every log store must pass it. */
export function runLogStoreContract(name: string, options: LogStoreContractOptions): void {
  async function withStore(fn: (store: OtpLogStore) => Promise<void>) {
    const store = await options.create();
    try {
      await fn(store);
    } finally {
      await options.teardown?.(store);
    }
  }

  describe(`OtpLogStore contract: ${name}`, () => {
    it("appends and reads back an entry", () =>
      withStore(async (store) => {
        const e = entry({ recipientEnc: "ofc1.v1.a.b.c", recipientIndex: "f".repeat(64), reference: "TXN-1" });
        await store.append(e);
        expect(await store.get(e.id)).toEqual(e);
        expect(await store.get("00000000-0000-4000-8000-999999999999")).toBeNull();
      }));

    it("patches by tenant and request, adding to the counters", () =>
      withStore(async (store) => {
        const e = entry();
        await store.append(e);
        expect(await store.update("t1", e.requestId!, { status: "failed", addWrongAttempts: 1, lastReason: "invalid" })).toBe(true);
        expect(await store.update("t1", e.requestId!, { status: "sent", addSends: 1, lastSentAt: T0 + 30_000, expiresAt: T0 + 330_000, lastReason: null })).toBe(true);
        expect(await store.get(e.id)).toMatchObject({ status: "sent", sendCount: 2, wrongAttempts: 1, lastReason: null, lastSentAt: T0 + 30_000, expiresAt: T0 + 330_000 });
        expect(await store.update("other-tenant", e.requestId!, { status: "verified" })).toBe(false);
        expect(await store.update("t1", "missing", { status: "verified" })).toBe(false);
      }));

    it("lists newest first with paging and a total", () =>
      withStore(async (store) => {
        for (let i = 0; i < 5; i++) await store.append(entry({ createdAt: T0 + i * 1000 }));
        const page1 = await store.list(filter(), 0, 2);
        const page3 = await store.list(filter(), 4, 2);
        expect(page1.total).toBe(5);
        expect(page1.entries.map((e) => e.createdAt)).toEqual([T0 + 4000, T0 + 3000]);
        expect(page3.entries.map((e) => e.createdAt)).toEqual([T0]);
      }));

    it("filters by time, tenant, purpose and reference", () =>
      withStore(async (store) => {
        await store.append(entry({ createdAt: T0 - 7_200_000 }));
        await store.append(entry({ tenantId: "t2" }));
        await store.append(entry({ purpose: "payment", reference: "TXN-9" }));
        await store.append(entry());
        expect((await store.list(filter(), 0, 10)).total).toBe(3);
        expect((await store.list(filter({ tenantId: "t2" }), 0, 10)).total).toBe(1);
        expect((await store.list(filter({ purpose: "payment" }), 0, 10)).total).toBe(1);
        expect((await store.list(filter({ reference: "TXN-9" }), 0, 10)).total).toBe(1);
      }));

    it("matches a recipient by index, or by mask on entries without one", () =>
      withStore(async (store) => {
        await store.append(entry({ recipientIndex: "a".repeat(64) }));
        await store.append(entry({ recipientIndex: "b".repeat(64) }));
        await store.append(entry({ recipientIndex: null }));
        await store.append(entry({ recipientIndex: null, recipientMasked: "******0002" }));
        const found = await store.list(filter({ recipientIndex: "a".repeat(64), recipientMasked: "******0001" }), 0, 10);
        expect(found.total).toBe(2);
        expect(found.entries.map((e) => e.recipientIndex).sort()).toEqual(["a".repeat(64), null].sort());
      }));

    it("derives expired for sent and failed entries past their expiry", () =>
      withStore(async (store) => {
        await store.append(entry({ status: "sent", expiresAt: T0 - 1 }));
        await store.append(entry({ status: "failed", expiresAt: T0 - 1 }));
        await store.append(entry({ status: "sent", expiresAt: T0 + 1 }));
        await store.append(entry({ status: "verified", expiresAt: T0 - 1, verifiedAt: T0 - 10 }));
        await store.append(entry({ status: "blocked", requestId: null, expiresAt: null, sendCount: 0 }));
        expect((await store.list(filter({ status: "expired" }), 0, 10)).total).toBe(2);
        expect((await store.list(filter({ status: "sent" }), 0, 10)).total).toBe(1);
        expect(await store.summary(filter({ status: "sent" }))).toEqual({
          sent: 1,
          verified: 1,
          failed: 0,
          locked: 0,
          send_failed: 0,
          blocked: 1,
          expired: 2,
        });
      }));

    it("purges entries created before a time", () =>
      withStore(async (store) => {
        const old = entry({ createdAt: T0 - 1000 });
        const fresh = entry({ createdAt: T0 });
        await store.append(old);
        await store.append(fresh);
        expect(await store.purge(T0)).toBe(1);
        expect(await store.get(old.id)).toBeNull();
        expect(await store.get(fresh.id)).not.toBeNull();
      }));

    it("records a reveal audit entry", () =>
      withStore(async (store) => {
        const e = entry();
        await store.append(e);
        await expect(
          store.appendReveal({ id: "00000000-0000-4000-9000-000000000001", logId: e.id, revealedBy: "admin-1", reason: "Member reports no SMS", at: T0 }),
        ).resolves.toBeUndefined();
      }));
  });
}
