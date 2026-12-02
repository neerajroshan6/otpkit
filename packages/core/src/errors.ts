export type OtpErrorCode =
  | "INVALID_CONFIG"
  | "INVALID_INPUT"
  | "CHANNEL_NOT_CONFIGURED"
  | "RATE_LIMITED"
  | "RESEND_COOLDOWN"
  | "RESEND_LIMIT"
  | "NOT_FOUND"
  | "PROVIDER_FAILED";

export class OtpError extends Error {
  readonly code: OtpErrorCode;
  /** Seconds the caller should wait before retrying, when known. */
  readonly retryAfterSec: number | undefined;

  constructor(code: OtpErrorCode, message: string, options: { retryAfterSec?: number; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "OtpError";
    this.code = code;
    this.retryAfterSec = options.retryAfterSec;
  }
}
