import type { Redis } from "ioredis";
import type { OtpRecord, OtpStore } from "@otpkitjs/core";

export interface RedisStoreOptions {
  /** Key prefix, so otpkit keys never collide with other data. */
  prefix?: string;
}

// Increments only when the hash exists, so a missing or expired request stays missing.
const INCREMENT_ATTEMPTS = `
if redis.call("EXISTS", KEYS[1]) == 0 then return false end
return redis.call("HINCRBY", KEYS[1], "attempts", 1)`;

// Starts the window on the first hit; later hits keep the original expiry.
const HIT = `
local n = redis.call("INCR", KEYS[1])
if n == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end
return n`;

// Compare-and-swap on resendCount; ARGV: ttl, expected count, then field/value pairs.
const REPLACE = `
local current = redis.call("HGET", KEYS[1], "resendCount")
if current == false or current ~= ARGV[2] then return 0 end
redis.call("DEL", KEYS[1])
redis.call("HSET", KEYS[1], unpack(ARGV, 3))
redis.call("EXPIRE", KEYS[1], ARGV[1])
return 1`;

const NUMBER_FIELDS = ["attempts", "resendCount", "createdAt", "lastSentAt", "expiresAt"] as const;

/**
 * Redis store built on an existing ioredis client (Redis 6+, Valkey,
 * ElastiCache, Upstash). Records are hashes with a TTL; counters use INCR.
 */
export function redisStore(client: Redis, options: RedisStoreOptions = {}): OtpStore {
  const prefix = options.prefix ?? "otpkit:";
  const recordKey = (tenantId: string, requestId: string) => `${prefix}otp:${tenantId}:${requestId}`;

  return {
    async save(record, ttlSec) {
      const key = recordKey(record.tenantId, record.requestId);
      const fields = Object.fromEntries(Object.entries(record).map(([k, v]) => [k, String(v)]));
      // DEL first so a replaced record keeps no stale fields.
      await client.multi().del(key).hset(key, fields).expire(key, ttlSec).exec();
    },

    async get(tenantId, requestId) {
      const hash = await client.hgetall(recordKey(tenantId, requestId));
      if (!hash["requestId"]) return null;
      const record: Record<string, unknown> = { ...hash };
      for (const f of NUMBER_FIELDS) record[f] = Number(hash[f]);
      return record as unknown as OtpRecord;
    },

    async incrementAttempts(tenantId, requestId) {
      const result = await client.eval(INCREMENT_ATTEMPTS, 1, recordKey(tenantId, requestId));
      return result === null ? null : Number(result);
    },

    async consume(tenantId, requestId) {
      return (await client.del(recordKey(tenantId, requestId))) === 1;
    },

    async replace(record, ttlSec, expectedResendCount) {
      const pairs = Object.entries(record).flatMap(([k, v]) => [k, String(v)]);
      const key = recordKey(record.tenantId, record.requestId);
      return Number(await client.eval(REPLACE, 1, key, ttlSec, String(expectedResendCount), ...pairs)) === 1;
    },

    async hit(key, windowSec) {
      return Number(await client.eval(HIT, 1, `${prefix}${key}`, windowSec));
    },
  };
}
