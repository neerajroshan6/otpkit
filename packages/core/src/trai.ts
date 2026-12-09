import { render } from "./policy.js";
import type { Template, TraiOtpKind } from "./types.js";

/**
 * Message layouts from Annexure A of the TRAI draft direction on OTP SMS
 * (September 2026, circulated via BSE Clearing notice 20260925-2). The draft
 * is not in force; register the rendered text as a DLT template tagged OTP.
 */
export const TRAI_TEMPLATES: Readonly<Record<TraiOtpKind, string>> = {
  service: "{{brand}}: Your {{purposeLabel}} OTP is {{code}}. This OTP is valid for {{ttlMin}} minutes. Do not share this OTP with anyone.",
  transaction:
    "{{brand}}: Your {{purposeLabel}} OTP is {{code}}. Ref: {{reference}}. This OTP is valid for {{ttlMin}} minutes. Do not share this OTP with anyone.",
};

export const MAX_REFERENCE_LENGTH = 30;

// The draft names "OTP verification" as too generic to count as a purpose.
const GENERIC_PURPOSES = new Set(["otp", "otp verification", "verification", "verification code", "verify", "code", "authentication"]);
const ADVISORY = /\b(do not|don't|never)\s+share\b/i;
const SAMPLE_CODE = "OTPKIT-SAMPLE-CODE";
const SAMPLE_REFERENCE = "OTPKIT-SAMPLE-REF";

export interface TraiCheckInput {
  template: Template;
  kind: TraiOtpKind;
  purpose: string;
  purposeLabel?: string;
  brand?: string;
  ttlMin: number;
}

/** Lists what the template's rendered text misses under the TRAI draft; empty when it passes. */
export function checkTraiTemplate(input: TraiCheckInput): string[] {
  const issues: string[] = [];
  const brand = input.brand?.trim() ?? "";
  const label = (input.purposeLabel ?? input.purpose).trim();
  if (!brand) issues.push("brand is not set");
  if (GENERIC_PURPOSES.has(label.toLowerCase())) issues.push(`purpose "${label}" is generic; name what the OTP is for`);

  const text = render(input.template, {
    code: SAMPLE_CODE,
    purpose: input.purpose,
    purposeLabel: label,
    channel: "sms",
    ttlMin: input.ttlMin,
    tenantId: "trai-check",
    brand,
    reference: SAMPLE_REFERENCE,
  });
  if (brand && !text.includes(brand)) issues.push("text does not name the brand");
  if (label && !text.includes(label)) issues.push("text does not state the purpose");
  if (!text.includes(SAMPLE_CODE)) issues.push("text does not contain the code");
  if (!new RegExp(`\\b${input.ttlMin}\\s*min`, "i").test(text)) issues.push("text does not state the validity in minutes");
  if (!ADVISORY.test(text)) issues.push('text has no "do not share" advisory');
  if (input.kind === "transaction" && !text.includes(SAMPLE_REFERENCE)) issues.push("transaction text does not carry the reference");
  return issues;
}
