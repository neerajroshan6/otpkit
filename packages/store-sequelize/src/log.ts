import { DataTypes, Op, fn, col, type ModelStatic, type Model, type QueryInterface, type Sequelize, type WhereOptions } from "sequelize";
import {
  EXPIRABLE_STATUSES,
  emptySummary,
  type OtpLogEntry,
  type OtpLogFilter,
  type OtpLogStatus,
  type OtpLogStore,
} from "@otpkitjs/core";

export interface SequelizeLogStoreOptions {
  /** Table for request log entries. */
  logTable?: string;
  /** Table for reveal audit entries. */
  revealTable?: string;
}

const DEFAULT_LOG_TABLE = "otpkit_request_logs";
const DEFAULT_REVEAL_TABLE = "otpkit_reveal_audits";
const EXPIRABLE = [...EXPIRABLE_STATUSES];

// Epoch-millisecond columns are BIGINT; pg returns BIGINT as a string.
const ms = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function logColumns() {
  return {
    id: { type: DataTypes.UUID, allowNull: false, primaryKey: true },
    tenant_id: { type: DataTypes.STRING(64), allowNull: false },
    request_id: { type: DataTypes.STRING(64), allowNull: true },
    purpose: { type: DataTypes.STRING(64), allowNull: false },
    channel: { type: DataTypes.STRING(32), allowNull: false },
    recipient_masked: { type: DataTypes.STRING(64), allowNull: false },
    recipient_enc: { type: DataTypes.TEXT, allowNull: true },
    recipient_index: { type: DataTypes.STRING(64), allowNull: true },
    reference: { type: DataTypes.STRING(64), allowNull: true },
    status: { type: DataTypes.STRING(16), allowNull: false },
    send_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    wrong_attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    last_reason: { type: DataTypes.STRING(32), allowNull: true },
    created_at: { type: DataTypes.BIGINT, allowNull: false },
    last_sent_at: { type: DataTypes.BIGINT, allowNull: false },
    expires_at: { type: DataTypes.BIGINT, allowNull: true },
    verified_at: { type: DataTypes.BIGINT, allowNull: true },
  };
}

function revealColumns() {
  return {
    id: { type: DataTypes.UUID, allowNull: false, primaryKey: true },
    log_id: { type: DataTypes.UUID, allowNull: false },
    revealed_by: { type: DataTypes.STRING(128), allowNull: false },
    reason: { type: DataTypes.STRING(500), allowNull: false },
    at: { type: DataTypes.BIGINT, allowNull: false },
  };
}

/** Creates the request log and reveal audit tables with their indexes. Call it from a migration `up`. */
export async function createOtpkitLogTables(queryInterface: QueryInterface, options: SequelizeLogStoreOptions = {}): Promise<void> {
  const logs = options.logTable ?? DEFAULT_LOG_TABLE;
  const reveals = options.revealTable ?? DEFAULT_REVEAL_TABLE;
  await queryInterface.createTable(logs, logColumns());
  await queryInterface.addIndex(logs, ["tenant_id", "request_id"], { name: `${logs}_request_idx` });
  await queryInterface.addIndex(logs, ["created_at"], { name: `${logs}_created_at_idx` });
  await queryInterface.addIndex(logs, ["recipient_index"], { name: `${logs}_recipient_index_idx` });
  await queryInterface.createTable(reveals, revealColumns());
  await queryInterface.addIndex(reveals, ["log_id"], { name: `${reveals}_log_id_idx` });
}

/** Drops both tables. Call it from a migration `down`. */
export async function dropOtpkitLogTables(queryInterface: QueryInterface, options: SequelizeLogStoreOptions = {}): Promise<void> {
  await queryInterface.dropTable(options.logTable ?? DEFAULT_LOG_TABLE);
  await queryInterface.dropTable(options.revealTable ?? DEFAULT_REVEAL_TABLE);
}

function toRow(e: OtpLogEntry) {
  return {
    id: e.id,
    tenant_id: e.tenantId,
    request_id: e.requestId,
    purpose: e.purpose,
    channel: e.channel,
    recipient_masked: e.recipientMasked,
    recipient_enc: e.recipientEnc,
    recipient_index: e.recipientIndex,
    reference: e.reference,
    status: e.status,
    send_count: e.sendCount,
    wrong_attempts: e.wrongAttempts,
    last_reason: e.lastReason,
    created_at: e.createdAt,
    last_sent_at: e.lastSentAt,
    expires_at: e.expiresAt,
    verified_at: e.verifiedAt,
  };
}

function toEntry(row: Model | Record<string, unknown>): OtpLogEntry {
  const r = ("get" in row && typeof row.get === "function" ? row.get({ plain: true }) : row) as Record<string, unknown>;
  return {
    id: String(r["id"]),
    tenantId: String(r["tenant_id"]),
    requestId: r["request_id"] === null ? null : String(r["request_id"]),
    purpose: String(r["purpose"]),
    channel: String(r["channel"]),
    recipientMasked: String(r["recipient_masked"]),
    recipientEnc: (r["recipient_enc"] as string | null) ?? null,
    recipientIndex: (r["recipient_index"] as string | null) ?? null,
    reference: (r["reference"] as string | null) ?? null,
    status: String(r["status"]) as OtpLogStatus,
    sendCount: Number(r["send_count"]),
    wrongAttempts: Number(r["wrong_attempts"]),
    lastReason: (r["last_reason"] as string | null) ?? null,
    createdAt: Number(r["created_at"]),
    lastSentAt: Number(r["last_sent_at"]),
    expiresAt: ms(r["expires_at"]),
    verifiedAt: ms(r["verified_at"]),
  };
}

// Everything in the filter except status.
function baseWhere(filter: OtpLogFilter): WhereOptions {
  const and: WhereOptions[] = [{ created_at: { [Op.gte]: filter.from, [Op.lte]: filter.to } }];
  if (filter.tenantId !== undefined) and.push({ tenant_id: filter.tenantId });
  if (filter.purpose !== undefined) and.push({ purpose: filter.purpose });
  if (filter.reference !== undefined) and.push({ reference: filter.reference });
  if (filter.recipientIndex !== undefined || filter.recipientMasked !== undefined) {
    const or: WhereOptions[] = [];
    if (filter.recipientIndex !== undefined) or.push({ recipient_index: filter.recipientIndex });
    if (filter.recipientMasked !== undefined) or.push({ recipient_index: null, recipient_masked: filter.recipientMasked });
    and.push({ [Op.or]: or });
  }
  return { [Op.and]: and };
}

const expiredWhere = (now: number): WhereOptions => ({ status: { [Op.in]: EXPIRABLE }, expires_at: { [Op.lt]: now } });
const notExpiredWhere = (now: number): WhereOptions => ({
  [Op.or]: [{ status: { [Op.notIn]: EXPIRABLE } }, { expires_at: null }, { expires_at: { [Op.gte]: now } }],
});

function statusWhere(status: OtpLogFilter["status"], now: number): WhereOptions | undefined {
  if (status === undefined) return undefined;
  if (status === "expired") return expiredWhere(now);
  if (EXPIRABLE.includes(status)) return { [Op.and]: [{ status }, notExpiredWhere(now)] };
  return { status };
}

/**
 * Request log on an existing Sequelize instance (Postgres, MySQL, MariaDB).
 * Create the tables with `createOtpkitLogTables` in a migration.
 */
export function sequelizeLogStore(sequelize: Sequelize, options: SequelizeLogStoreOptions = {}): OtpLogStore {
  const logTable = options.logTable ?? DEFAULT_LOG_TABLE;
  const revealTable = options.revealTable ?? DEFAULT_REVEAL_TABLE;
  const Logs: ModelStatic<Model> = sequelize.define(`otpkit_log_${logTable}`, logColumns(), { tableName: logTable, timestamps: false });
  const Reveals: ModelStatic<Model> = sequelize.define(`otpkit_reveal_${revealTable}`, revealColumns(), { tableName: revealTable, timestamps: false });

  return {
    async append(entry) {
      await Logs.create(toRow(entry));
    },

    async update(tenantId, requestId, patch) {
      const where = { tenant_id: tenantId, request_id: requestId };
      const { addSends, addWrongAttempts, ...fields } = patch;
      const columns: Record<string, unknown> = {};
      if (fields.status !== undefined) columns["status"] = fields.status;
      if (fields.lastSentAt !== undefined) columns["last_sent_at"] = fields.lastSentAt;
      if (fields.expiresAt !== undefined) columns["expires_at"] = fields.expiresAt;
      if (fields.verifiedAt !== undefined) columns["verified_at"] = fields.verifiedAt;
      if (fields.lastReason !== undefined) columns["last_reason"] = fields.lastReason;
      const increments: Record<string, number> = {};
      if (addSends) increments["send_count"] = addSends;
      if (addWrongAttempts) increments["wrong_attempts"] = addWrongAttempts;

      return sequelize.transaction(async (transaction) => {
        if ((await Logs.count({ where, transaction })) === 0) return false;
        if (Object.keys(columns).length) await Logs.update(columns, { where, transaction });
        if (Object.keys(increments).length) await Logs.increment(increments, { where, transaction });
        return true;
      });
    },

    async get(id) {
      const row = await Logs.findByPk(id);
      return row ? toEntry(row) : null;
    },

    async list(filter, offset, limit) {
      const status = statusWhere(filter.status, filter.now);
      const where = status ? { [Op.and]: [baseWhere(filter), status] } : baseWhere(filter);
      const { count, rows } = await Logs.findAndCountAll({ where, order: [["created_at", "DESC"], ["id", "DESC"]], offset, limit });
      return { total: count, entries: rows.map(toEntry) };
    },

    async summary(filter) {
      const base = baseWhere(filter);
      const grouped = (await Logs.findAll({
        where: { [Op.and]: [base, notExpiredWhere(filter.now)] },
        attributes: ["status", [fn("COUNT", col("id")), "count"]],
        group: ["status"],
        raw: true,
      })) as unknown as Array<{ status: OtpLogStatus; count: string | number }>;
      const counts = emptySummary();
      for (const g of grouped) counts[g.status] = Number(g.count);
      counts.expired = await Logs.count({ where: { [Op.and]: [base, expiredWhere(filter.now)] } });
      return counts;
    },

    async purge(before) {
      return Logs.destroy({ where: { created_at: { [Op.lt]: before } } });
    },

    async appendReveal(audit) {
      await Reveals.create({ id: audit.id, log_id: audit.logId, revealed_by: audit.revealedBy, reason: audit.reason, at: audit.at });
    },
  };
}
