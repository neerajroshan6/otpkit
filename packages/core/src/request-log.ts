import type { FieldCipher } from "./field-crypto.js";
import type { Channel } from "./types.js";

export const OTP_LOG_STATUSES = ["sent", "verified", "failed", "locked", "send_failed", "blocked"] as const;
/**
 * `failed`: wrong code entered; `locked`: too many wrong codes; `send_failed`:
 * every provider failed; `blocked`: a rate limit refused the send.
 */
export type OtpLogStatus = (typeof OTP_LOG_STATUSES)[number];
/** Stored statuses plus `expired`, derived for `sent` and `failed` entries past `expiresAt`. */
export type OtpLogViewStatus = OtpLogStatus | "expired";
export const OTP_LOG_VIEW_STATUSES: readonly OtpLogViewStatus[] = [...OTP_LOG_STATUSES, "expired"];
export const EXPIRABLE_STATUSES: readonly OtpLogStatus[] = ["sent", "failed"];

/** One OTP request as kept in the request log. Never holds the code. */
export interface OtpLogEntry {
  id: string;
  tenantId: string;
  /** Null when a rate limit refused the send before a request existed. */
  requestId: string | null;
  purpose: string;
  channel: Channel;
  /** From `maskRecipient`, e.g. `******0001`. */
  recipientMasked: string;
  /** Ciphertext from the configured cipher; null without one. */
  recipientEnc: string | null;
  /** Blind index for exact search; null without a cipher. */
  recipientIndex: string | null;
  reference: string | null;
  status: OtpLogStatus;
  /** Sends for this request, resends included; 0 when refused. */
  sendCount: number;
  wrongAttempts: number;
  /** Latest failure reason, e.g. `rate_limited`, `provider_failed`, `invalid`. */
  lastReason: string | null;
  /** Epoch milliseconds. */
  createdAt: number;
  lastSentAt: number;
  expiresAt: number | null;
  verifiedAt: number | null;
}

/** Store-level filter; `listRequests` builds it from an `OtpLogQuery`. */
export interface OtpLogFilter {
  tenantId?: string;
  purpose?: string;
  status?: OtpLogViewStatus;
  /** Inclusive `createdAt` range, epoch milliseconds. */
  from: number;
  to: number;
  /** Exact match on `recipientIndex`; entries without one match on `recipientMasked`. */
  recipientIndex?: string;
  recipientMasked?: string;
  reference?: string;
  /** Reference time for the derived `expired` status. */
  now: number;
}

export interface OtpLogPatch {
  status?: OtpLogStatus;
  lastSentAt?: number;
  expiresAt?: number;
  verifiedAt?: number;
  lastReason?: string | null;
  /** Added to `sendCount`. */
  addSends?: number;
  /** Added to `wrongAttempts`. */
  addWrongAttempts?: number;
}

export interface OtpRevealAudit {
  id: string;
  logId: string;
  /** Who revealed, as the caller identifies them (admin key id, user id). */
  revealedBy: string;
  reason: string;
  /** Epoch milliseconds. */
  at: number;
}

/**
 * Durable history of OTP requests. Implementations should pass
 * `runLogStoreContract` from `@otpkitjs/store-tests`.
 */
export interface OtpLogStore {
  append(entry: OtpLogEntry): Promise<void>;
  /** Applies the patch to the entry for this request; returns false when none matches. */
  update(tenantId: string, requestId: string, patch: OtpLogPatch): Promise<boolean>;
  get(id: string): Promise<OtpLogEntry | null>;
  /** Entries matching the filter, newest first. */
  list(filter: OtpLogFilter, offset: number, limit: number): Promise<{ total: number; entries: OtpLogEntry[] }>;
  /** Entry counts per view status for the filter; `filter.status` is ignored. */
  summary(filter: OtpLogFilter): Promise<Record<OtpLogViewStatus, number>>;
  /** Deletes entries created before `before` (epoch ms); returns entries removed. */
  purge(before: number): Promise<number>;
  /** Must complete before a revealed recipient is returned. */
  appendReveal(audit: OtpRevealAudit): Promise<void>;
}

export interface RequestLogConfig {
  store: OtpLogStore;
  /** Stores each recipient encrypted with a blind index: enables exact search and reveal. */
  cipher?: FieldCipher;
  /** Lets `revealRecipient` decrypt; needs `cipher`. Default false. */
  allowReveal?: boolean;
  /** Days `purgeRequestLog` keeps. Default 90. */
  retentionDays?: number;
}

export interface OtpLogQuery {
  tenantId?: string;
  purpose?: string;
  status?: OtpLogViewStatus;
  /** Epoch milliseconds; default 7 days before `to`. */
  from?: number;
  /** Epoch milliseconds; default now. */
  to?: number;
  /** Full phone number or email; matched exactly with a cipher, by mask without one. */
  recipient?: string;
  reference?: string;
  /** From 1. Default 1. */
  page?: number;
  /** 1 to 100. Default 30. */
  pageSize?: number;
}

/** A log entry as listed: derived status, no ciphertext or index. */
export type OtpLogView = Omit<OtpLogEntry, "recipientEnc" | "recipientIndex" | "status"> & {
  status: OtpLogViewStatus;
  /** True when a reveal is configured and this entry holds ciphertext. */
  canReveal: boolean;
};

export interface OtpLogPage {
  total: number;
  page: number;
  pageSize: number;
  from: number;
  to: number;
  summary: Record<OtpLogViewStatus, number>;
  entries: OtpLogView[];
}

export interface RevealInput {
  id: string;
  /** 10 to 500 characters; stored in the audit entry. */
  reason: string;
  revealedBy: string;
  /** When set, entries of other tenants answer NOT_FOUND. */
  tenantId?: string;
}

/** `expired` for a `sent` or `failed` entry past `expiresAt`, otherwise the stored status. */
export function viewStatus(entry: Pick<OtpLogEntry, "status" | "expiresAt">, now: number): OtpLogViewStatus {
  return EXPIRABLE_STATUSES.includes(entry.status) && entry.expiresAt !== null && entry.expiresAt < now ? "expired" : entry.status;
}

/** Reference matcher for stores that filter in memory. */
export function matchesLogFilter(entry: OtpLogEntry, filter: OtpLogFilter, ignoreStatus = false): boolean {
  if (entry.createdAt < filter.from || entry.createdAt > filter.to) return false;
  if (filter.tenantId !== undefined && entry.tenantId !== filter.tenantId) return false;
  if (filter.purpose !== undefined && entry.purpose !== filter.purpose) return false;
  if (filter.reference !== undefined && entry.reference !== filter.reference) return false;
  if (filter.recipientIndex !== undefined || filter.recipientMasked !== undefined) {
    const byIndex = filter.recipientIndex !== undefined && entry.recipientIndex === filter.recipientIndex;
    const byMask = entry.recipientIndex === null && filter.recipientMasked !== undefined && entry.recipientMasked === filter.recipientMasked;
    if (!byIndex && !byMask) return false;
  }
  if (!ignoreStatus && filter.status !== undefined && viewStatus(entry, filter.now) !== filter.status) return false;
  return true;
}

export function emptySummary(): Record<OtpLogViewStatus, number> {
  return Object.fromEntries(OTP_LOG_VIEW_STATUSES.map((s) => [s, 0])) as Record<OtpLogViewStatus, number>;
}
