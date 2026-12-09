import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { hmac } from "./crypto.js";
import { OtpError } from "./errors.js";

const PREFIX = "ofc1";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MIN_INDEX_SECRET_BYTES = 32;
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;

export interface FieldCipherConfig {
  /** 32-byte AES keys by id, as bytes or base64. Keep a retired key until its values are re-encrypted. */
  keys: Record<string, string | Uint8Array>;
  /** Id of the key that encrypts new values. */
  currentKeyId: string;
  /** HMAC key for `blindIndex`, at least 32 bytes; keep it separate from the AES keys. */
  indexSecret: string;
}

/**
 * Encrypts personal data such as phone numbers for storage. `context` is bound
 * as AES-GCM associated data, so a value copied to another column or table
 * fails to decrypt; pass the same context to `decrypt`.
 */
export interface FieldCipher {
  /** Returns `ofc1.<keyId>.<iv>.<tag>.<ciphertext>`, base64url parts. */
  encrypt(plaintext: string, context?: string): string;
  /** Throws `INVALID_INPUT` for a tampered token, a wrong context or an unknown key id. */
  decrypt(token: string, context?: string): string;
  /** Deterministic HMAC for equality lookups without decrypting; same input and context, same output. */
  blindIndex(value: string, context?: string): string;
  /** True when the token uses a key other than `currentKeyId`. */
  needsReencrypt(token: string): boolean;
}

function toKey(id: string, value: string | Uint8Array): Buffer {
  if (!KEY_ID.test(id)) throw new OtpError("INVALID_CONFIG", `field key id "${id}" must match ${KEY_ID}`);
  const key = typeof value === "string" ? Buffer.from(value, "base64") : Buffer.from(value);
  if (key.length !== KEY_BYTES) throw new OtpError("INVALID_CONFIG", `field key "${id}" must be ${KEY_BYTES} bytes`);
  return key;
}

export function createFieldCipher(config: FieldCipherConfig): FieldCipher {
  const keys = new Map(Object.entries(config.keys ?? {}).map(([id, value]) => [id, toKey(id, value)]));
  const current = keys.get(config.currentKeyId);
  if (!current) throw new OtpError("INVALID_CONFIG", `currentKeyId "${config.currentKeyId}" is not in keys`);
  if (Buffer.byteLength(config.indexSecret ?? "") < MIN_INDEX_SECRET_BYTES)
    throw new OtpError("INVALID_CONFIG", `indexSecret must be at least ${MIN_INDEX_SECRET_BYTES} bytes`);
  const { currentKeyId, indexSecret } = config;
  const undecryptable = () => new OtpError("INVALID_INPUT", "field value cannot be decrypted");

  function parse(token: string) {
    const parts = typeof token === "string" ? token.split(".") : [];
    if (parts.length !== 5 || parts[0] !== PREFIX) throw undecryptable();
    return { keyId: parts[1]!, iv: parts[2]!, tag: parts[3]!, data: parts[4]! };
  }

  return {
    encrypt(plaintext, context = "") {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", current, iv);
      cipher.setAAD(Buffer.from(context, "utf8"));
      const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [PREFIX, currentKeyId, iv.toString("base64url"), tag.toString("base64url"), data.toString("base64url")].join(".");
    },

    decrypt(token, context = "") {
      const { keyId, iv, tag, data } = parse(token);
      const key = keys.get(keyId);
      if (!key) throw undecryptable();
      const ivBytes = Buffer.from(iv, "base64url");
      const tagBytes = Buffer.from(tag, "base64url");
      if (ivBytes.length !== IV_BYTES || tagBytes.length !== TAG_BYTES) throw undecryptable();
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, ivBytes, { authTagLength: TAG_BYTES });
        decipher.setAAD(Buffer.from(context, "utf8"));
        decipher.setAuthTag(tagBytes);
        return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
      } catch (err) {
        throw new OtpError("INVALID_INPUT", "field value cannot be decrypted", { cause: err });
      }
    },

    blindIndex(value, context = "") {
      return hmac(indexSecret, "blind-index", context, value);
    },

    needsReencrypt(token) {
      return parse(token).keyId !== currentKeyId;
    },
  };
}
