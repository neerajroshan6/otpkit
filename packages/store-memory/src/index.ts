import type { OtpRecord, OtpStore } from "@otpkitjs/core";

interface Entry<T> {
  value: T;
  expiresAt: number;
}

export interface MemoryStoreOptions {
  /** Clock override for tests. */
  now?: () => number;
}

/**
 * In-process store for development and tests. State is lost on restart and
 * is not shared across processes, so do not use it behind a load balancer.
 */
export function memoryStore(options: MemoryStoreOptions = {}): OtpStore {
  const now = options.now ?? Date.now;
  const records = new Map<string, Entry<OtpRecord>>();
  const counters = new Map<string, Entry<number>>();
  const key = (tenantId: string, requestId: string) => `${tenantId}\u0000${requestId}`;

  function live<T>(map: Map<string, Entry<T>>, k: string): Entry<T> | undefined {
    const entry = map.get(k);
    if (entry && entry.expiresAt <= now()) {
      map.delete(k);
      return undefined;
    }
    return entry;
  }

  return {
    async save(record, ttlSec) {
      records.set(key(record.tenantId, record.requestId), { value: { ...record }, expiresAt: now() + ttlSec * 1000 });
    },
    async get(tenantId, requestId) {
      const entry = live(records, key(tenantId, requestId));
      return entry ? { ...entry.value } : null;
    },
    async incrementAttempts(tenantId, requestId) {
      const entry = live(records, key(tenantId, requestId));
      if (!entry) return null;
      entry.value.attempts += 1;
      return entry.value.attempts;
    },
    async consume(tenantId, requestId) {
      const k = key(tenantId, requestId);
      return live(records, k) !== undefined && records.delete(k);
    },
    async replace(record, ttlSec, expectedResendCount) {
      const k = key(record.tenantId, record.requestId);
      const entry = live(records, k);
      if (!entry || entry.value.resendCount !== expectedResendCount) return false;
      records.set(k, { value: { ...record }, expiresAt: now() + ttlSec * 1000 });
      return true;
    },
    async hit(k, windowSec) {
      const entry = live(counters, k);
      if (entry) return ++entry.value;
      counters.set(k, { value: 1, expiresAt: now() + windowSec * 1000 });
      return 1;
    },
  };
}

export { memoryLogStore, type MemoryLogStore } from "./log.js";
