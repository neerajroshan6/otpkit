import type { RequestLogConfig } from "./request-log.js";

/** Delivery channel for a one-time code. */
export type Channel = "sms" | "email" | "whatsapp" | "voice" | (string & {});

/** Persisted state of one OTP request. Holds no plaintext code or recipient. */
export interface OtpRecord {
  tenantId: string;
  requestId: string;
  purpose: string;
  channel: Channel;
  /** HMAC of the recipient; resend checks the caller's recipient against it. */
  recipientHash: string;
  /** HMAC of the code bound to tenant, request and purpose. */
  codeHash: string;
  attempts: number;
  resendCount: number;
  /** Epoch milliseconds. */
  createdAt: number;
  lastSentAt: number;
  expiresAt: number;
}

/**
 * Storage backend. Implementations must pass `runStoreContract` from
 * `@otpkitjs/store-tests`, which checks TTL, single use and atomicity.
 */
export interface OtpStore {
  /** Inserts or replaces the record; it must disappear after `ttlSec`. */
  save(record: OtpRecord, ttlSec: number): Promise<void>;
  /** Returns the live record, or null when missing or expired. */
  get(tenantId: string, requestId: string): Promise<OtpRecord | null>;
  /** Atomically increments attempts; returns the new count, or null when missing. */
  incrementAttempts(tenantId: string, requestId: string): Promise<number | null>;
  /** Atomically deletes the record; returns true for exactly one caller. */
  consume(tenantId: string, requestId: string): Promise<boolean>;
  /**
   * Atomic compare-and-swap: replaces the record only if it still exists and
   * its `resendCount` equals `expectedResendCount`; resets its TTL to `ttlSec`.
   * Returns true for exactly one of several concurrent callers.
   */
  replace(record: OtpRecord, ttlSec: number, expectedResendCount: number): Promise<boolean>;
  /** Increments a fixed-window counter and returns the count in the current window. */
  hit(key: string, windowSec: number): Promise<number>;
}

export interface OtpMessage {
  tenantId: string;
  requestId: string;
  channel: Channel;
  purpose: string;
  to: string;
  body: string;
  code: string;
  expiresInSec: number;
}

export interface SendReceipt {
  /** Provider's message ID; delivery reports refer to it. */
  messageId?: string;
}

export type DeliveryStatus = "delivered" | "failed" | "undelivered" | "expired" | "queued" | "sent";

export interface DeliveryReport {
  messageId: string;
  status: DeliveryStatus;
  /** Provider's own status or error code, unmodified. */
  providerStatus?: string;
  /** Epoch milliseconds when the provider reports the status change. */
  at?: number;
}

/** Raw inbound webhook request, as received by the HTTP layer. */
export interface DeliveryReportInput {
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  /** Unparsed body; signature checks usually need the exact bytes. */
  rawBody?: string | Buffer;
}

/** Delivery backend for one channel (SMS gateway, email, WhatsApp). */
export interface OtpProvider {
  readonly name: string;
  send(message: OtpMessage): Promise<SendReceipt | void>;
  /**
   * Parses a delivery-status webhook from this provider. Must verify the
   * provider's signature and throw when it is missing or wrong.
   */
  parseDeliveryReport?(input: DeliveryReportInput): DeliveryReport[] | Promise<DeliveryReport[]>;
}

interface EventBase {
  tenantId: string;
  /** Epoch milliseconds. */
  at: number;
}

/** Lifecycle events for metrics, audit and alerting. They never carry codes or recipients. */
export type OtpEvent =
  | (EventBase & { type: "sent"; requestId: string; channel: Channel; purpose: string; provider: string; messageId?: string; resend: boolean })
  | (EventBase & { type: "provider_failed"; requestId: string; channel: Channel; purpose: string; provider: string })
  | (EventBase & { type: "send_failed"; requestId: string; channel: Channel; purpose: string })
  | (EventBase & { type: "rate_limited"; purpose: string; scope: "ip" | "recipient" })
  | (EventBase & { type: "verified"; requestId: string; channel: Channel; purpose: string })
  | (EventBase & { type: "verify_failed"; requestId: string; reason: VerifyFailure; channel?: Channel; purpose?: string })
  | (EventBase & { type: "delivery"; provider: string; messageId: string; status: DeliveryStatus; providerStatus?: string });

export type OtpEventListener = (event: OtpEvent) => void | Promise<void>;

export interface Logger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface TemplateContext {
  code: string;
  purpose: string;
  /** `policy.purposeLabels[purpose]`, or the purpose itself. */
  purposeLabel: string;
  channel: Channel;
  ttlMin: number;
  tenantId: string;
  /** `policy.brand`, or an empty string. */
  brand: string;
  /** The caller's `reference`, or an empty string. */
  reference: string;
}

/**
 * A string with `{{code}}`, `{{ttlMin}}`, `{{purpose}}`, `{{purposeLabel}}`,
 * `{{brand}}` and `{{reference}}` placeholders, or a function.
 */
export type Template = string | ((ctx: TemplateContext) => string);

export interface RateLimit {
  max: number;
  windowSec: number;
}

export interface OtpPolicy {
  length: number;
  type: "numeric" | "alphanumeric";
  ttlSec: number;
  maxAttempts: number;
  resendCooldownSec: number;
  maxResends: number;
  /** Sends per recipient + purpose within the window. */
  perRecipient: RateLimit;
  /** Sends per client IP within the window; skipped when `ip` is not passed. */
  perIp: RateLimit;
  /** Templates keyed by purpose; `default` applies when no key matches. */
  templates: Record<string, Template>;
  /** Sender name for `{{brand}}`; it should match the registered SMS header. */
  brand?: string;
  /** Text for `{{purposeLabel}}` keyed by purpose, e.g. `{ login: "account login" }`. */
  purposeLabels?: Record<string, string>;
  /** Checks each template against the TRAI draft OTP SMS format; off when unset. */
  trai?: TraiPolicy;
  /** Normalizes phone recipients to E.164 before hashing, rate limits and sending; off when unset. */
  phone?: PhonePolicy;
}

export interface PhonePolicy {
  /** Country calling code without "+", e.g. "91". Numbers without a code get this one. */
  countryCode: string;
  /** Digits in a national number for that country, e.g. 10 for India. */
  nationalLength: number;
}

/**
 * `service` OTPs (e.g. login) need brand, purpose, validity and a do-not-share
 * advisory; `transaction` OTPs also need a reference such as an order number.
 */
export type TraiOtpKind = "service" | "transaction";

export interface TraiPolicy {
  /** `warn` logs each problem once; `strict` refuses to send. */
  mode: "warn" | "strict";
  kind: TraiOtpKind;
}

export interface OtpKitConfig {
  store: OtpStore;
  /** One provider per channel, or an ordered list tried until one succeeds. */
  providers: Partial<Record<Channel, OtpProvider | OtpProvider[]>>;
  /** HMAC key, at least 32 bytes. Load it from env or a secrets manager. */
  secret: string;
  policy?: Partial<OtpPolicy>;
  /** Per-tenant overrides merged over `policy`. */
  resolvePolicy?: (tenantId: string) => Partial<OtpPolicy> | Promise<Partial<OtpPolicy>>;
  logger?: Logger;
  /** Event listeners. A throwing listener is logged and never breaks the OTP flow. */
  onEvent?: OtpEventListener | OtpEventListener[];
  /** Durable request history for dashboards and audits; off when unset. */
  requestLog?: RequestLogConfig;
  /** Clock override for tests. */
  now?: () => number;
}

export interface SendInput {
  recipient: string;
  channel: Channel;
  purpose: string;
  tenantId?: string;
  ip?: string;
  /**
   * Fills `{{reference}}`, e.g. a transaction or order number; at most 30
   * characters. It is sent in the message body, so never pass personal data.
   */
  reference?: string;
}

export interface SendResult {
  requestId: string;
  /** Provider message ID, when the provider returns one. */
  messageId?: string;
  expiresAt: number;
  resendAvailableAt: number;
}

export interface VerifyInput {
  requestId: string;
  code: string;
  purpose: string;
  tenantId?: string;
}

export type VerifyFailure = "not_found" | "invalid" | "too_many_attempts" | "purpose_mismatch";

export type VerifyResult = { ok: true } | { ok: false; reason: VerifyFailure; attemptsLeft?: number };

export interface ResendInput {
  requestId: string;
  recipient: string;
  tenantId?: string;
  ip?: string;
  /** Same as `SendInput.reference`; it is not stored, so pass it again. */
  reference?: string;
}
