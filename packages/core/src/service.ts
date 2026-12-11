import { generateCode, generateRequestId, hmac, maskRecipient, safeEqualHex } from "./crypto.js";
import { OtpError } from "./errors.js";
import { mergePolicy, render, templateFor } from "./policy.js";
import { MAX_REFERENCE_LENGTH, checkTraiTemplate } from "./trai.js";
import { createLogRecorder } from "./log-recorder.js";
import { normalizePhone } from "./phone.js";
import type { OtpLogPage, OtpLogQuery, RevealInput } from "./request-log.js";
import type {
  Channel,
  DeliveryReport,
  DeliveryReportInput,
  OtpEvent,
  OtpKitConfig,
  OtpPolicy,
  OtpProvider,
  OtpRecord,
  ResendInput,
  SendInput,
  SendResult,
  VerifyInput,
  VerifyResult,
} from "./types.js";

const DEFAULT_TENANT = "default";
const MIN_SECRET_BYTES = 32;

// Distributes Omit over each member of the event union.
type EventInput = OtpEvent extends infer E ? (E extends OtpEvent ? Omit<E, "at"> : never) : never;

export interface OtpService {
  send(input: SendInput): Promise<SendResult>;
  verify(input: VerifyInput): Promise<VerifyResult>;
  resend(input: ResendInput): Promise<SendResult>;
  /**
   * Parses a delivery-status webhook with the named provider's parser and
   * emits a `delivery` event per report. Throws `NOT_FOUND` for an unknown
   * provider and passes through the provider's signature errors.
   */
  handleDeliveryReport(providerName: string, input: DeliveryReportInput, tenantId?: string): Promise<DeliveryReport[]>;
  /** Pages through the request log with per-status counts; needs `requestLog`. */
  listRequests(query?: OtpLogQuery): Promise<OtpLogPage>;
  /**
   * Decrypts one entry's recipient after writing an audit entry; needs
   * `requestLog.cipher` and `requestLog.allowReveal`.
   */
  revealRecipient(input: RevealInput): Promise<string>;
  /** Deletes log entries older than `requestLog.retentionDays`; run it on a schedule. */
  purgeRequestLog(): Promise<number>;
}

export function createOtpService(config: OtpKitConfig): OtpService {
  if (Buffer.byteLength(config.secret ?? "") < MIN_SECRET_BYTES)
    throw new OtpError("INVALID_CONFIG", `secret must be at least ${MIN_SECRET_BYTES} bytes`);
  if (!config.store) throw new OtpError("INVALID_CONFIG", "store is required");

  const { store, secret, logger } = config;
  const now = config.now ?? Date.now;
  const listeners = config.onEvent === undefined ? [] : Array.isArray(config.onEvent) ? config.onEvent : [config.onEvent];
  // Fails fast on a bad global policy instead of on the first request.
  mergePolicy(config.policy);
  const log = createLogRecorder(config.requestLog, now, logger);

  function emit(event: EventInput): void {
    const full = { ...event, at: now() } as OtpEvent;
    for (const listener of listeners) {
      try {
        Promise.resolve(listener(full)).catch((err) => logger?.error("otp event listener failed", { type: full.type, error: String(err) }));
      } catch (err) {
        logger?.error("otp event listener failed", { type: full.type, error: String(err) });
      }
    }
  }

  async function policyFor(tenantId: string): Promise<OtpPolicy> {
    const override = config.resolvePolicy ? await config.resolvePolicy(tenantId) : undefined;
    return mergePolicy(config.policy, override);
  }

  function providersFor(channel: Channel): OtpProvider[] {
    const entry = config.providers[channel];
    const list = entry === undefined ? [] : Array.isArray(entry) ? entry : [entry];
    if (list.length === 0) throw new OtpError("CHANNEL_NOT_CONFIGURED", `no provider for channel "${channel}"`);
    return list;
  }

  // Keys of TRAI problems already logged in warn mode, so each logs once.
  const traiWarned = new Set<string>();

  function checkReference(reference: string | undefined): void {
    if (reference === undefined) return;
    if (typeof reference !== "string" || !reference.trim() || reference.length > MAX_REFERENCE_LENGTH || /[\r\n]/.test(reference))
      throw new OtpError("INVALID_INPUT", `reference must be 1 to ${MAX_REFERENCE_LENGTH} characters on one line`);
  }

  function enforceTrai(tenantId: string, purpose: string, policy: OtpPolicy, reference: string | undefined): void {
    if (!policy.trai) return;
    const template = templateFor(policy.templates, purpose);
    const issues = checkTraiTemplate({
      template,
      kind: policy.trai.kind,
      purpose,
      ttlMin: Math.ceil(policy.ttlSec / 60),
      ...(policy.brand === undefined ? {} : { brand: policy.brand }),
      ...(policy.purposeLabels?.[purpose] === undefined ? {} : { purposeLabel: policy.purposeLabels[purpose] }),
    });
    const missingReference = policy.trai.kind === "transaction" && reference === undefined;
    if (policy.trai.mode === "strict") {
      if (issues.length) throw new OtpError("INVALID_CONFIG", `template for "${purpose}" fails the TRAI OTP format: ${issues.join("; ")}`);
      if (missingReference) throw new OtpError("INVALID_INPUT", "reference is required for a transaction OTP");
      return;
    }
    const all = missingReference ? [...issues, "reference is missing for a transaction OTP"] : issues;
    if (!all.length) return;
    const key = `${tenantId}:${purpose}:${all.join("|")}`;
    if (traiWarned.has(key)) return;
    traiWarned.add(key);
    logger?.warn("otp template fails the TRAI OTP format", { tenantId, purpose, issues: all });
  }

  function normalizeRecipient(recipient: string, policy: OtpPolicy): string {
    const trimmed = recipient.trim();
    if (trimmed.includes("@")) return trimmed.toLowerCase();
    return policy.phone ? normalizePhone(trimmed, policy.phone) : trimmed;
  }

  async function enforceRateLimits(tenantId: string, purpose: string, recipientHash: string, ip: string | undefined, policy: OtpPolicy) {
    if (ip) {
      const count = await store.hit(`rl:${tenantId}:ip:${hmac(secret, "ip", ip)}`, policy.perIp.windowSec);
      if (count > policy.perIp.max) {
        emit({ type: "rate_limited", tenantId, purpose, scope: "ip" });
        throw new OtpError("RATE_LIMITED", "too many requests from this IP", { retryAfterSec: policy.perIp.windowSec });
      }
    }
    const count = await store.hit(`rl:${tenantId}:rcpt:${purpose}:${recipientHash}`, policy.perRecipient.windowSec);
    if (count > policy.perRecipient.max) {
      emit({ type: "rate_limited", tenantId, purpose, scope: "recipient" });
      throw new OtpError("RATE_LIMITED", "too many requests for this recipient", { retryAfterSec: policy.perRecipient.windowSec });
    }
  }

  async function deliver(
    record: OtpRecord,
    to: string,
    code: string,
    policy: OtpPolicy,
    resend: boolean,
    reference: string | undefined,
  ): Promise<string | undefined> {
    const body = render(templateFor(policy.templates, record.purpose), {
      code,
      purpose: record.purpose,
      purposeLabel: policy.purposeLabels?.[record.purpose] ?? record.purpose,
      channel: record.channel,
      ttlMin: Math.ceil(policy.ttlSec / 60),
      tenantId: record.tenantId,
      brand: policy.brand ?? "",
      reference: reference ?? "",
    });
    const ids = { tenantId: record.tenantId, requestId: record.requestId, channel: record.channel, purpose: record.purpose };
    const meta = { ...ids, to: maskRecipient(to) };
    let lastError: unknown;
    for (const provider of providersFor(record.channel)) {
      try {
        const receipt = await provider.send({ ...ids, to, body, code, expiresInSec: policy.ttlSec });
        const messageId = receipt?.messageId;
        logger?.info("otp sent", { ...meta, provider: provider.name, messageId });
        emit({ type: "sent", ...ids, provider: provider.name, resend, ...(messageId === undefined ? {} : { messageId }) });
        return messageId;
      } catch (err) {
        lastError = err;
        logger?.warn("otp provider failed", { ...meta, provider: provider.name, error: String(err) });
        emit({ type: "provider_failed", ...ids, provider: provider.name });
      }
    }
    emit({ type: "send_failed", ...ids });
    throw new OtpError("PROVIDER_FAILED", "all providers failed to send the code", { cause: lastError });
  }

  function buildRecord(base: Omit<OtpRecord, "codeHash" | "lastSentAt" | "expiresAt" | "attempts">, code: string, policy: OtpPolicy): OtpRecord {
    const sentAt = now();
    return {
      ...base,
      codeHash: hmac(secret, "code", base.tenantId, base.requestId, base.purpose, code),
      attempts: 0,
      lastSentAt: sentAt,
      expiresAt: sentAt + policy.ttlSec * 1000,
    };
  }

  function result(record: OtpRecord, policy: OtpPolicy, messageId: string | undefined): SendResult {
    return {
      requestId: record.requestId,
      ...(messageId === undefined ? {} : { messageId }),
      expiresAt: record.expiresAt,
      resendAvailableAt: record.lastSentAt + policy.resendCooldownSec * 1000,
    };
  }

  async function checkCode(tenantId: string, input: VerifyInput): Promise<{ result: VerifyResult; record?: OtpRecord }> {
    const record = await store.get(tenantId, input.requestId);
    if (!record || record.expiresAt <= now()) return { result: { ok: false, reason: "not_found" } };

    const policy = await policyFor(tenantId);
    // Counts every attempt, including wrong-purpose ones, before comparing.
    const attempts = await store.incrementAttempts(tenantId, input.requestId);
    if (attempts === null) return { result: { ok: false, reason: "not_found" }, record };
    if (attempts > policy.maxAttempts) {
      await store.consume(tenantId, input.requestId);
      return { result: { ok: false, reason: "too_many_attempts", attemptsLeft: 0 }, record };
    }
    const attemptsLeft = policy.maxAttempts - attempts;
    if (record.purpose !== input.purpose) return { result: { ok: false, reason: "purpose_mismatch", attemptsLeft }, record };

    const code = (input.code ?? "").trim();
    const candidate = policy.type === "alphanumeric" ? code.toUpperCase() : code;
    const expected = hmac(secret, "code", tenantId, record.requestId, record.purpose, candidate);
    if (!safeEqualHex(expected, record.codeHash)) {
      if (attemptsLeft === 0) {
        await store.consume(tenantId, input.requestId);
        return { result: { ok: false, reason: "too_many_attempts", attemptsLeft: 0 }, record };
      }
      return { result: { ok: false, reason: "invalid", attemptsLeft }, record };
    }
    // Only one concurrent verifier wins the delete.
    const won = await store.consume(tenantId, input.requestId);
    return { result: won ? { ok: true } : { ok: false, reason: "not_found" }, record };
  }

  return {
    async send(input) {
      if (!input.recipient?.trim() || !input.purpose || !input.channel)
        throw new OtpError("INVALID_INPUT", "recipient, channel and purpose are required");
      checkReference(input.reference);
      const tenantId = input.tenantId ?? DEFAULT_TENANT;
      const policy = await policyFor(tenantId);
      providersFor(input.channel);
      enforceTrai(tenantId, input.purpose, policy, input.reference);

      const to = normalizeRecipient(input.recipient, policy);
      const recipientHash = hmac(secret, "rcpt", tenantId, to);
      try {
        await enforceRateLimits(tenantId, input.purpose, recipientHash, input.ip, policy);
      } catch (err) {
        // One blocked entry per recipient per window, so a flood of refused sends cannot flood the log.
        if (err instanceof OtpError && config.requestLog) {
          const first = (await store.hit(`lg:${tenantId}:blocked:${input.purpose}:${recipientHash}`, policy.perRecipient.windowSec)) === 1;
          if (first) await log.blocked(tenantId, input.purpose, input.channel, to, input.reference, err.code.toLowerCase());
        }
        throw err;
      }

      const code = generateCode(policy.length, policy.type);
      const record = buildRecord(
        { tenantId, requestId: generateRequestId(), purpose: input.purpose, channel: input.channel, recipientHash, resendCount: 0, createdAt: now() },
        code,
        policy,
      );
      await store.save(record, policy.ttlSec);
      let messageId: string | undefined;
      try {
        messageId = await deliver(record, to, code, policy, false, input.reference);
      } catch (err) {
        await store.consume(tenantId, record.requestId);
        await log.sendFailed(record, to, input.reference);
        throw err;
      }
      await log.sent(record, to, input.reference);
      return result(record, policy, messageId);
    },

    async verify(input) {
      const tenantId = input.tenantId ?? DEFAULT_TENANT;
      const { result: res, record } = await checkCode(tenantId, input);
      const ids = { tenantId, requestId: input.requestId, ...(record ? { channel: record.channel, purpose: record.purpose } : {}) };
      if (res.ok && record) emit({ type: "verified", ...ids, channel: record.channel, purpose: record.purpose });
      else if (!res.ok) emit({ type: "verify_failed", ...ids, reason: res.reason });
      await log.verified(tenantId, input.requestId, res);
      return res;
    },

    async resend(input) {
      checkReference(input.reference);
      const tenantId = input.tenantId ?? DEFAULT_TENANT;
      const policy = await policyFor(tenantId);
      const record = await store.get(tenantId, input.requestId);
      const to = normalizeRecipient(input.recipient ?? "", policy);
      // Same error for missing request and wrong recipient, so neither leaks.
      if (!record || record.expiresAt <= now() || !safeEqualHex(hmac(secret, "rcpt", tenantId, to), record.recipientHash))
        throw new OtpError("NOT_FOUND", "otp request not found");

      enforceTrai(tenantId, record.purpose, policy, input.reference);
      try {
        const readyAt = record.lastSentAt + policy.resendCooldownSec * 1000;
        if (now() < readyAt)
          throw new OtpError("RESEND_COOLDOWN", "resend not allowed yet", { retryAfterSec: Math.ceil((readyAt - now()) / 1000) });
        if (record.resendCount >= policy.maxResends) throw new OtpError("RESEND_LIMIT", "resend limit reached");
        await enforceRateLimits(tenantId, record.purpose, record.recipientHash, input.ip, policy);
      } catch (err) {
        if (err instanceof OtpError) await log.resendRefused(record, err.code.toLowerCase());
        throw err;
      }

      const code = generateCode(policy.length, policy.type);
      const next = buildRecord({ ...record, resendCount: record.resendCount + 1 }, code, policy);
      // Swap before sending: a consumed request or a concurrent resend makes this fail, so no SMS goes out.
      if (!(await store.replace(next, policy.ttlSec, record.resendCount))) {
        if (await store.get(tenantId, input.requestId)) throw new OtpError("RESEND_COOLDOWN", "resend already in progress", { retryAfterSec: policy.resendCooldownSec });
        throw new OtpError("NOT_FOUND", "otp request not found");
      }
      let messageId: string | undefined;
      try {
        messageId = await deliver(next, to, code, policy, true, input.reference);
      } catch (err) {
        await log.resendFailed(next);
        throw err;
      }
      await log.resent(next, to, input.reference);
      return result(next, policy, messageId);
    },

    async handleDeliveryReport(providerName, input, tenantId = DEFAULT_TENANT) {
      const provider = Object.values(config.providers)
        .flatMap((entry) => (entry === undefined ? [] : Array.isArray(entry) ? entry : [entry]))
        .find((p) => p.name === providerName);
      if (!provider?.parseDeliveryReport) throw new OtpError("NOT_FOUND", `no delivery-report handler for provider "${providerName}"`);
      const reports = await provider.parseDeliveryReport(input);
      for (const r of reports) {
        emit({ type: "delivery", tenantId, provider: provider.name, messageId: r.messageId, status: r.status, ...(r.providerStatus === undefined ? {} : { providerStatus: r.providerStatus }) });
      }
      return reports;
    },

    async listRequests(query = {}) {
      const recipient = query.recipient?.trim();
      if (!recipient || recipient.includes("@")) return log.list(query);
      const policy = await policyFor(query.tenantId ?? DEFAULT_TENANT);
      if (!policy.phone) return log.list(query);
      // A search term that is not a valid number is matched as typed.
      let normalized = recipient;
      try {
        normalized = normalizePhone(recipient, policy.phone);
      } catch {}
      return log.list({ ...query, recipient: normalized });
    },
    revealRecipient: (input) => log.reveal(input),
    purgeRequestLog: () => log.purge(),
  };
}
