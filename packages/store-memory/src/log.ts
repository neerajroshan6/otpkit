import {
  emptySummary,
  matchesLogFilter,
  viewStatus,
  type OtpLogEntry,
  type OtpLogStore,
  type OtpRevealAudit,
} from "@otpkitjs/core";

export interface MemoryLogStore extends OtpLogStore {
  /** Audit entries written by reveals, oldest first. */
  readonly reveals: readonly OtpRevealAudit[];
}

/** In-process request log for development and tests; lost on restart, not shared across processes. */
export function memoryLogStore(): MemoryLogStore {
  const entries = new Map<string, OtpLogEntry>();
  const reveals: OtpRevealAudit[] = [];
  const byRequest = (tenantId: string, requestId: string) =>
    [...entries.values()].find((e) => e.tenantId === tenantId && e.requestId === requestId);
  const newestFirst = (a: OtpLogEntry, b: OtpLogEntry) => b.createdAt - a.createdAt;

  return {
    reveals,
    async append(entry) {
      entries.set(entry.id, { ...entry });
    },
    async update(tenantId, requestId, patch) {
      const entry = byRequest(tenantId, requestId);
      if (!entry) return false;
      const { addSends, addWrongAttempts, ...fields } = patch;
      Object.assign(entry, fields);
      entry.sendCount += addSends ?? 0;
      entry.wrongAttempts += addWrongAttempts ?? 0;
      return true;
    },
    async get(id) {
      const entry = entries.get(id);
      return entry ? { ...entry } : null;
    },
    async list(filter, offset, limit) {
      const matched = [...entries.values()].filter((e) => matchesLogFilter(e, filter)).sort(newestFirst);
      return { total: matched.length, entries: matched.slice(offset, offset + limit).map((e) => ({ ...e })) };
    },
    async summary(filter) {
      const counts = emptySummary();
      for (const e of entries.values()) if (matchesLogFilter(e, filter, true)) counts[viewStatus(e, filter.now)] += 1;
      return counts;
    },
    async purge(before) {
      let removed = 0;
      for (const [id, e] of entries) if (e.createdAt < before && entries.delete(id)) removed += 1;
      return removed;
    },
    async appendReveal(audit) {
      reveals.push({ ...audit });
    },
  };
}
