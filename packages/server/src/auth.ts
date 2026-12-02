import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export interface ApiKey {
  /** Label for logs; never the key itself. */
  id: string;
  /** SHA-256 hex of the key, from `hashApiKey` or `otpkit-server gen-key`. */
  keyHash: string;
  /** Tenant this key acts for. Callers cannot choose another tenant. */
  tenantId?: string;
}

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** Random 32-byte key with a recognizable prefix, so leaked keys are easy to scan for. */
export function generateApiKey(): string {
  return `otpk_${randomBytes(32).toString("base64url")}`;
}

/** Returns the matching key, comparing against every entry so timing does not reveal position. */
export function findApiKey(keys: readonly ApiKey[], presented: string): ApiKey | undefined {
  const hash = Buffer.from(hashApiKey(presented), "hex");
  let match: ApiKey | undefined;
  for (const key of keys) {
    const candidate = Buffer.from(key.keyHash, "hex");
    if (candidate.length === hash.length && timingSafeEqual(candidate, hash) && !match) match = key;
  }
  return match;
}

export function bearerToken(header: string | undefined): string | undefined {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return match?.[1];
}
