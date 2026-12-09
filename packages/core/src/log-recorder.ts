import { randomUUID } from "node:crypto";
import { maskRecipient } from "./crypto.js";
import { OtpError } from "./errors.js";
import {
  OTP_LOG_VIEW_STATUSES,
  viewStatus,
  type OtpLogEntry,
  type OtpLogFilter,
  type OtpLogPage,
  type OtpLogPatch,
  type OtpLogQuery,
  type RequestLogConfig,
  type RevealInput,
} from "./request-log.js";
import type { Channel, Logger, OtpRecord, VerifyResult } from "./types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RANGE_MS = 7 * DAY_MS;
const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 100;
const REASON_MIN = 10;
const REASON_MAX = 500;
// Associated data and index domain for recipients in the request log.
const RECIPIENT_CONTEXT = "otpkit.request_log.recipient";
const RECIPIENT_INDEX = "recipient";

export interface LogRecorder {
  sent(record: OtpRecord, to: string, reference: string | undefined): Promise<void>;
  sendFailed(record: OtpRecord, to: string, reference: string | undefined): Promise<void>;
  blocked(tenantId: string, purpose: string, channel: Channel, to: string, reference: string | undefined, reason: string): Promise<void>;
  resent(record: OtpRecord, to: string, reference: string | undefined): Promise<void>;
  resendFailed(record: OtpRecord): Promise<void>;
  resendRefused(record: OtpRecord, reason: string): Promise<void>;
  verified(tenantId: string, requestId: string, result: VerifyResult): Promise<void>;
  list(query: OtpLogQuery): Promise<OtpLogPage>;
  reveal(input: RevealInput): Promise<string>;
  purge(): Promise<number>;
}

const notConfigured = () => new OtpError("INVALID_CONFIG", "requestLog is not configured");

/** Writes the request log from the OTP flow; a failed write is logged and never breaks the flow. */
export function createLogRecorder(config: RequestLogConfig | undefined, now: () => number, logger: Logger | undefined): LogRecorder {
  const store = config?.store;
  const cipher = config?.cipher;
  const canReveal = !!(config?.allowReveal && cipher);
  if (config?.allowReveal && !cipher) throw new OtpError("INVALID_CONFIG", "requestLog.allowReveal needs requestLog.cipher");
  const retentionDays = config?.retentionDays ?? DEFAULT_RETENTION_DAYS;
  if (!Number.isInteger(retentionDays) || retentionDays < 1)
    throw new OtpError("INVALID_CONFIG", "requestLog.retentionDays must be a positive integer");

  async function safely(action: string, write: () => Promise<unknown>): Promise<void> {
    if (!store) return;
    try {
      await write();
    } catch (err) {
      logger?.error("otp request log write failed", { action, error: String(err) });
    }
  }

  function recipientFields(to: string) {
    return {
      recipientMasked: maskRecipient(to),
      recipientEnc: cipher ? cipher.encrypt(to, RECIPIENT_CONTEXT) : null,
      recipientIndex: cipher ? cipher.blindIndex(to, RECIPIENT_INDEX) : null,
    };
  }

  function entry(base: Pick<OtpLogEntry, "tenantId" | "requestId" | "purpose" | "channel" | "status" | "sendCount" | "lastReason" | "expiresAt">, to: string, reference: string | undefined): OtpLogEntry {
    const t = now();
    return { id: randomUUID(), ...recipientFields(to), reference: reference ?? null, wrongAttempts: 0, createdAt: t, lastSentAt: t, verifiedAt: null, ...base };
  }

  const patch = (record: OtpRecord, p: OtpLogPatch) => store!.update(record.tenantId, record.requestId, p);

  return {
    sent: (record, to, reference) =>
      safely("sent", () =>
        store!.append(
          entry({ tenantId: record.tenantId, requestId: record.requestId, purpose: record.purpose, channel: record.channel, status: "sent", sendCount: 1, lastReason: null, expiresAt: record.expiresAt }, to, reference),
        ),
      ),

    sendFailed: (record, to, reference) =>
      safely("send_failed", () =>
        store!.append(
          entry(
            { tenantId: record.tenantId, requestId: record.requestId, purpose: record.purpose, channel: record.channel, status: "send_failed", sendCount: 0, lastReason: "provider_failed", expiresAt: null },
            to,
            reference,
          ),
        ),
      ),

    blocked: (tenantId, purpose, channel, to, reference, reason) =>
      safely("blocked", () =>
        store!.append(entry({ tenantId, requestId: null, purpose, channel, status: "blocked", sendCount: 0, lastReason: reason, expiresAt: null }, to, reference)),
      ),

    resent: (record, to, reference) =>
      safely("resent", async () => {
        const updated = await patch(record, { status: "sent", lastSentAt: record.lastSentAt, expiresAt: record.expiresAt, lastReason: null, addSends: 1 });
        // The log may have been switched on after the first send.
        if (!updated)
          await store!.append(
            entry({ tenantId: record.tenantId, requestId: record.requestId, purpose: record.purpose, channel: record.channel, status: "sent", sendCount: 1, lastReason: null, expiresAt: record.expiresAt }, to, reference),
          );
      }),

    resendFailed: (record) => safely("resend_failed", () => patch(record, { status: "send_failed", lastReason: "provider_failed" })),

    resendRefused: (record, reason) => safely("resend_refused", () => patch(record, { lastReason: reason })),

    verified: (tenantId, requestId, result) =>
      safely("verified", () => {
        if (result.ok) return store!.update(tenantId, requestId, { status: "verified", verifiedAt: now(), lastReason: null });
        if (result.reason === "invalid") return store!.update(tenantId, requestId, { status: "failed", addWrongAttempts: 1, lastReason: "invalid" });
        if (result.reason === "too_many_attempts")
          return store!.update(tenantId, requestId, { status: "locked", addWrongAttempts: 1, lastReason: "too_many_attempts" });
        return store!.update(tenantId, requestId, { lastReason: result.reason });
      }),

    async list(query) {
      if (!store) throw notConfigured();
      const t = now();
      const to = query.to ?? t;
      const from = query.from ?? to - DEFAULT_RANGE_MS;
      const page = query.page ?? 1;
      const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
      if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) throw new OtpError("INVALID_INPUT", "from must be before to");
      if (!Number.isInteger(page) || page < 1) throw new OtpError("INVALID_INPUT", "page must be a positive integer");
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE)
        throw new OtpError("INVALID_INPUT", `pageSize must be 1 to ${MAX_PAGE_SIZE}`);
      if (query.status !== undefined && !OTP_LOG_VIEW_STATUSES.includes(query.status)) throw new OtpError("INVALID_INPUT", "unknown status");

      const filter: OtpLogFilter = { from, to, now: t };
      if (query.tenantId) filter.tenantId = query.tenantId;
      if (query.purpose) filter.purpose = query.purpose;
      if (query.status) filter.status = query.status;
      if (query.reference) filter.reference = query.reference;
      const recipient = query.recipient?.trim();
      if (recipient) {
        const normalized = recipient.includes("@") ? recipient.toLowerCase() : recipient;
        filter.recipientMasked = maskRecipient(normalized);
        if (cipher) filter.recipientIndex = cipher.blindIndex(normalized, RECIPIENT_INDEX);
      }

      const [{ total, entries }, summary] = await Promise.all([store.list(filter, (page - 1) * pageSize, pageSize), store.summary(filter)]);
      return {
        total,
        page,
        pageSize,
        from,
        to,
        summary,
        entries: entries.map(({ recipientEnc, recipientIndex: _index, ...rest }) => ({ ...rest, status: viewStatus(rest, t), canReveal: canReveal && recipientEnc !== null })),
      };
    },

    async reveal({ id, reason, revealedBy, tenantId }) {
      if (!store) throw notConfigured();
      if (!canReveal) throw new OtpError("INVALID_CONFIG", "reveal is off; set requestLog.cipher and requestLog.allowReveal");
      const text = typeof reason === "string" ? reason.trim() : "";
      if (text.length < REASON_MIN || text.length > REASON_MAX) throw new OtpError("INVALID_INPUT", `reason must be ${REASON_MIN} to ${REASON_MAX} characters`);
      if (!revealedBy?.trim()) throw new OtpError("INVALID_INPUT", "revealedBy is required");
      const found = await store.get(id);
      if (!found?.recipientEnc || (tenantId !== undefined && found.tenantId !== tenantId))
        throw new OtpError("NOT_FOUND", "no stored recipient for this entry");
      const recipient = cipher!.decrypt(found.recipientEnc, RECIPIENT_CONTEXT);
      // Audit first: a failed audit write means no reveal.
      await store.appendReveal({ id: randomUUID(), logId: id, revealedBy: revealedBy.trim(), reason: text, at: now() });
      logger?.info("otp recipient revealed", { logId: id, revealedBy: revealedBy.trim() });
      return recipient;
    },

    async purge() {
      if (!store) throw notConfigured();
      return store.purge(now() - retentionDays * DAY_MS);
    },
  };
}
