import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Sequelize } from "sequelize";
import { runLogStoreContract, runStoreContract } from "@otpkitjs/store-tests";
import { createOtpkitLogTables, createOtpkitTables, dropOtpkitLogTables, dropOtpkitTables, sequelizeLogStore, sequelizeStore } from "@otpkitjs/store-sequelize";

const url = process.env["OTPKIT_PG_URL"];

if (!url) {
  describe("sequelizeStore", () => it.skip("set OTPKIT_PG_URL to run against Postgres", () => {}));
} else {
  const sequelize = new Sequelize(url, { logging: false, pool: { max: 10 } });
  // Unique table names per run, so the suite never touches existing tables.
  const suffix = `${process.pid}_${Date.now()}`;
  const tables = { requestsTable: `otpkit_requests_t${suffix}`, countersTable: `otpkit_counters_t${suffix}` };
  const logTables = { logTable: `otpkit_request_logs_t${suffix}`, revealTable: `otpkit_reveal_audits_t${suffix}` };
  const qi = sequelize.getQueryInterface();

  beforeAll(async () => {
    await createOtpkitTables(qi, tables);
    await createOtpkitLogTables(qi, logTables);
  });
  afterAll(async () => {
    await dropOtpkitTables(qi, tables);
    await dropOtpkitLogTables(qi, logTables);
    await sequelize.close();
  });

  runStoreContract("sequelizeStore (postgres)", {
    create: () => sequelizeStore(sequelize, tables),
    teardown: async () => {
      await qi.bulkDelete(tables.requestsTable, {});
      await qi.bulkDelete(tables.countersTable, {});
    },
  });

  runLogStoreContract("sequelizeLogStore (postgres)", {
    create: () => sequelizeLogStore(sequelize, logTables),
    teardown: async () => {
      await qi.bulkDelete(logTables.logTable, {});
      await qi.bulkDelete(logTables.revealTable, {});
    },
  });

  describe("sequelizeStore.cleanup", () => {
    it("purges expired requests and counters only", async () => {
      let clock = Date.now();
      const store = sequelizeStore(sequelize, { ...tables, now: () => clock });
      const base = { tenantId: "t1", purpose: "login", channel: "sms", recipientHash: "a".repeat(64), codeHash: "b".repeat(64), attempts: 0, resendCount: 0, createdAt: clock, lastSentAt: clock, expiresAt: clock + 60_000 };
      await store.save({ ...base, requestId: "short" }, 10);
      await store.save({ ...base, requestId: "long" }, 600);
      await store.hit("rl:t1:cleanup", 10);

      clock += 11_000;
      expect(await store.cleanup()).toBe(2);
      expect(await store.get("t1", "long")).not.toBeNull();
      await qi.bulkDelete(tables.requestsTable, {});
    });
  });
}
