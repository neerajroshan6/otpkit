import { DataTypes, Op, UniqueConstraintError, type ModelStatic, type Model, type QueryInterface, type Sequelize } from "sequelize";
import type { OtpRecord, OtpStore } from "@otpkitjs/core";

export interface SequelizeStoreOptions {
  /** Table for OTP requests. */
  requestsTable?: string;
  /** Table for rate-limit counters. */
  countersTable?: string;
  /** Clock override for tests. */
  now?: () => number;
}

export interface SequelizeOtpStore extends OtpStore {
  /** Deletes expired requests and counters; returns rows removed. Run it on a schedule. */
  cleanup(): Promise<number>;
}

const DEFAULT_REQUESTS_TABLE = "otpkit_requests";
const DEFAULT_COUNTERS_TABLE = "otpkit_counters";

// Epoch-millisecond columns are BIGINT; pg returns BIGINT as a string.
const ms = (v: unknown) => Number(v);

function requestColumns() {
  return {
    tenant_id: { type: DataTypes.STRING(64), allowNull: false, primaryKey: true },
    request_id: { type: DataTypes.STRING(64), allowNull: false, primaryKey: true },
    purpose: { type: DataTypes.STRING(64), allowNull: false },
    channel: { type: DataTypes.STRING(32), allowNull: false },
    recipient_hash: { type: DataTypes.STRING(64), allowNull: false },
    code_hash: { type: DataTypes.STRING(64), allowNull: false },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    resend_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    created_at: { type: DataTypes.BIGINT, allowNull: false },
    last_sent_at: { type: DataTypes.BIGINT, allowNull: false },
    expires_at: { type: DataTypes.BIGINT, allowNull: false },
    /** When the store drops the row; set from the save TTL. */
    purge_at: { type: DataTypes.BIGINT, allowNull: false },
  };
}

function counterColumns() {
  return {
    key: { type: DataTypes.STRING(255), allowNull: false, primaryKey: true },
    count: { type: DataTypes.INTEGER, allowNull: false },
    window_ends_at: { type: DataTypes.BIGINT, allowNull: false },
  };
}

/** Creates both tables and their purge indexes. Call it from a migration `up`. */
export async function createOtpkitTables(queryInterface: QueryInterface, options: SequelizeStoreOptions = {}): Promise<void> {
  const requests = options.requestsTable ?? DEFAULT_REQUESTS_TABLE;
  const counters = options.countersTable ?? DEFAULT_COUNTERS_TABLE;
  await queryInterface.createTable(requests, requestColumns());
  await queryInterface.addIndex(requests, ["purge_at"], { name: `${requests}_purge_at_idx` });
  await queryInterface.createTable(counters, counterColumns());
  await queryInterface.addIndex(counters, ["window_ends_at"], { name: `${counters}_window_ends_at_idx` });
}

/** Drops both tables. Call it from a migration `down`. */
export async function dropOtpkitTables(queryInterface: QueryInterface, options: SequelizeStoreOptions = {}): Promise<void> {
  await queryInterface.dropTable(options.requestsTable ?? DEFAULT_REQUESTS_TABLE);
  await queryInterface.dropTable(options.countersTable ?? DEFAULT_COUNTERS_TABLE);
}

/**
 * SQL store built on an existing Sequelize instance (Postgres, MySQL,
 * MariaDB). Create the tables with `createOtpkitTables` in a migration,
 * and run `cleanup()` on a schedule to purge expired rows.
 */
export function sequelizeStore(sequelize: Sequelize, options: SequelizeStoreOptions = {}): SequelizeOtpStore {
  const now = options.now ?? Date.now;
  const requestsTable = options.requestsTable ?? DEFAULT_REQUESTS_TABLE;
  const countersTable = options.countersTable ?? DEFAULT_COUNTERS_TABLE;

  // Model names carry the table name so two stores on one instance do not clash.
  const Requests: ModelStatic<Model> = sequelize.define(`otpkit_request_${requestsTable}`, requestColumns(), {
    tableName: requestsTable,
    timestamps: false,
  });
  const Counters: ModelStatic<Model> = sequelize.define(`otpkit_counter_${countersTable}`, counterColumns(), {
    tableName: countersTable,
    timestamps: false,
  });

  const live = (tenantId: string, requestId: string) => ({
    tenant_id: tenantId,
    request_id: requestId,
    purge_at: { [Op.gt]: now() },
  });

  function toRow(record: OtpRecord, ttlSec: number) {
    return {
      tenant_id: record.tenantId,
      request_id: record.requestId,
      purpose: record.purpose,
      channel: record.channel,
      recipient_hash: record.recipientHash,
      code_hash: record.codeHash,
      attempts: record.attempts,
      resend_count: record.resendCount,
      created_at: record.createdAt,
      last_sent_at: record.lastSentAt,
      expires_at: record.expiresAt,
      purge_at: now() + ttlSec * 1000,
    };
  }

  function toRecord(row: Model): OtpRecord {
    const r = row.get({ plain: true }) as Record<string, unknown>;
    return {
      tenantId: String(r["tenant_id"]),
      requestId: String(r["request_id"]),
      purpose: String(r["purpose"]),
      channel: String(r["channel"]),
      recipientHash: String(r["recipient_hash"]),
      codeHash: String(r["code_hash"]),
      attempts: Number(r["attempts"]),
      resendCount: Number(r["resend_count"]),
      createdAt: ms(r["created_at"]),
      lastSentAt: ms(r["last_sent_at"]),
      expiresAt: ms(r["expires_at"]),
    };
  }

  return {
    async save(record, ttlSec) {
      await Requests.upsert(toRow(record, ttlSec));
    },

    async replace(record, ttlSec, expectedResendCount) {
      // One conditional UPDATE, so the check and the write are atomic.
      const [affected] = await Requests.update(toRow(record, ttlSec), {
        where: { ...live(record.tenantId, record.requestId), resend_count: expectedResendCount },
      });
      return affected === 1;
    },

    async get(tenantId, requestId) {
      const row = await Requests.findOne({ where: live(tenantId, requestId) });
      return row ? toRecord(row) : null;
    },

    async incrementAttempts(tenantId, requestId) {
      // The UPDATE locks the row, so the read in the same transaction sees this increment only.
      return sequelize.transaction(async (transaction) => {
        await Requests.increment("attempts", { by: 1, where: live(tenantId, requestId), transaction });
        const row = await Requests.findOne({ where: live(tenantId, requestId), transaction });
        return row ? Number(row.get("attempts")) : null;
      });
    },

    async consume(tenantId, requestId) {
      return (await Requests.destroy({ where: live(tenantId, requestId) })) === 1;
    },

    async hit(key, windowSec) {
      const run = () =>
        sequelize.transaction(async (transaction) => {
          const row = await Counters.findOne({ where: { key }, lock: transaction.LOCK.UPDATE, transaction });
          const t = now();
          if (!row) {
            await Counters.create({ key, count: 1, window_ends_at: t + windowSec * 1000 }, { transaction });
            return 1;
          }
          if (ms(row.get("window_ends_at")) <= t) {
            await row.update({ count: 1, window_ends_at: t + windowSec * 1000 }, { transaction });
            return 1;
          }
          await row.increment("count", { by: 1, transaction });
          await row.reload({ transaction });
          return Number(row.get("count"));
        });
      // Two first hits can race on the INSERT; the loser retries and finds the row.
      for (let attempt = 0; ; attempt++) {
        try {
          return await run();
        } catch (err) {
          if (!(err instanceof UniqueConstraintError) || attempt >= 2) throw err;
        }
      }
    },

    async cleanup() {
      const t = now();
      const requests = await Requests.destroy({ where: { purge_at: { [Op.lte]: t } } });
      const counters = await Counters.destroy({ where: { window_ends_at: { [Op.lte]: t } } });
      return requests + counters;
    },
  };
}
export { sequelizeLogStore, createOtpkitLogTables, dropOtpkitLogTables, type SequelizeLogStoreOptions } from "./log.js";
