import { OtpError } from "./errors.js";
import type { OtpPolicy, Template, TemplateContext } from "./types.js";

export const DEFAULT_POLICY: OtpPolicy = {
  length: 6,
  type: "numeric",
  ttlSec: 300,
  maxAttempts: 5,
  resendCooldownSec: 30,
  maxResends: 3,
  perRecipient: { max: 5, windowSec: 3600 },
  perIp: { max: 20, windowSec: 3600 },
  templates: { default: "Your verification code is {{code}}. It is valid for {{ttlMin}} minutes." },
};

export function mergePolicy(...layers: Array<Partial<OtpPolicy> | undefined>): OtpPolicy {
  const merged = { ...DEFAULT_POLICY, templates: { ...DEFAULT_POLICY.templates } };
  for (const layer of layers) {
    if (!layer) continue;
    const { templates, ...rest } = layer;
    Object.assign(merged, rest);
    if (templates) Object.assign(merged.templates, templates);
  }
  validatePolicy(merged);
  return merged;
}

function validatePolicy(p: OtpPolicy): void {
  const positiveInts: Array<[string, number]> = [
    ["length", p.length],
    ["ttlSec", p.ttlSec],
    ["maxAttempts", p.maxAttempts],
    ["perRecipient.max", p.perRecipient.max],
    ["perRecipient.windowSec", p.perRecipient.windowSec],
    ["perIp.max", p.perIp.max],
    ["perIp.windowSec", p.perIp.windowSec],
  ];
  for (const [name, v] of positiveInts) {
    if (!Number.isInteger(v) || v < 1) throw new OtpError("INVALID_CONFIG", `policy.${name} must be a positive integer`);
  }
  if (p.length < 4 || p.length > 12) throw new OtpError("INVALID_CONFIG", "policy.length must be between 4 and 12");
  if (!Number.isInteger(p.resendCooldownSec) || p.resendCooldownSec < 0)
    throw new OtpError("INVALID_CONFIG", "policy.resendCooldownSec must be a non-negative integer");
  if (!Number.isInteger(p.maxResends) || p.maxResends < 0)
    throw new OtpError("INVALID_CONFIG", "policy.maxResends must be a non-negative integer");
}

export function renderTemplate(templates: Record<string, Template>, ctx: TemplateContext): string {
  const template = templates[ctx.purpose] ?? templates["default"];
  if (template === undefined) throw new OtpError("INVALID_CONFIG", `no template for purpose "${ctx.purpose}"`);
  if (typeof template === "function") return template(ctx);
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key: string) => {
    const value = (ctx as unknown as Record<string, unknown>)[key];
    return value === undefined ? match : String(value);
  });
}
