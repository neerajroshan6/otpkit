export { createOtpService, type OtpService } from "./service.js";
export { OtpError, type OtpErrorCode } from "./errors.js";
export { DEFAULT_POLICY } from "./policy.js";
export { maskRecipient } from "./crypto.js";
export { normalizePhone } from "./phone.js";
export { TRAI_TEMPLATES, MAX_REFERENCE_LENGTH, checkTraiTemplate, type TraiCheckInput } from "./trai.js";
export { createFieldCipher, type FieldCipher, type FieldCipherConfig } from "./field-crypto.js";
export {
  OTP_LOG_STATUSES,
  OTP_LOG_VIEW_STATUSES,
  EXPIRABLE_STATUSES,
  viewStatus,
  matchesLogFilter,
  emptySummary,
  type OtpLogStatus,
  type OtpLogViewStatus,
  type OtpLogEntry,
  type OtpLogFilter,
  type OtpLogPatch,
  type OtpRevealAudit,
  type OtpLogStore,
  type RequestLogConfig,
  type OtpLogQuery,
  type OtpLogView,
  type OtpLogPage,
  type RevealInput,
} from "./request-log.js";
export type * from "./types.js";
