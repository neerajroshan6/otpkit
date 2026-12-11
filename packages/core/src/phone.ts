import { OtpError } from "./errors.js";
import type { PhonePolicy } from "./types.js";

const SEPARATORS = /[\s().-]/g;
// E.164: a country code that does not start with 0, then up to 15 digits in total.
const E164_DIGITS = /^[1-9]\d{7,14}$/;

/**
 * Returns `phone` in E.164 form (`+919000000001`). Accepts the national number,
 * a leading trunk `0`, the country code with or without `+` or `00`, and
 * spaces, dashes, dots or brackets. Throws `INVALID_INPUT` for anything else.
 */
export function normalizePhone(phone: string, policy: PhonePolicy): string {
  const { countryCode, nationalLength } = policy;
  const compact = phone.trim().replace(SEPARATORS, "");
  let digits: string;
  if (compact.startsWith("+")) digits = compact.slice(1);
  else if (compact.startsWith("00")) digits = compact.slice(2);
  else if (compact.length === nationalLength + 1 && compact.startsWith("0")) digits = countryCode + compact.slice(1);
  else if (compact.length === nationalLength) digits = countryCode + compact;
  else digits = compact;

  // "+91 (0) 9000000001" keeps the trunk 0 after the country code.
  const home = countryCode.length + nationalLength;
  if (digits.length === home + 1 && digits.startsWith(`${countryCode}0`)) digits = countryCode + digits.slice(countryCode.length + 1);

  if (!E164_DIGITS.test(digits)) throw new OtpError("INVALID_INPUT", "recipient is not a valid phone number");
  // Country codes are prefix-free, so a number with the home code must have the home length.
  if (digits.startsWith(countryCode) && digits.length !== home)
    throw new OtpError("INVALID_INPUT", "recipient is not a valid phone number");
  return `+${digits}`;
}

export function validatePhonePolicy(policy: PhonePolicy): void {
  if (typeof policy.countryCode !== "string" || !/^[1-9]\d{0,2}$/.test(policy.countryCode))
    throw new OtpError("INVALID_CONFIG", 'policy.phone.countryCode must be 1 to 3 digits without "+", e.g. "91"');
  const { nationalLength } = policy;
  if (!Number.isInteger(nationalLength) || nationalLength < 4 || policy.countryCode.length + nationalLength > 15)
    throw new OtpError("INVALID_CONFIG", "policy.phone.nationalLength must be an integer from 4 up to 15 digits with the country code");
}
