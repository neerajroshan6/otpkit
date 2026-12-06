import { afterAll, describe, it } from "vitest";
import { Redis } from "ioredis";
import { runStoreContract } from "@otpkitjs/store-tests";
import { redisStore } from "@otpkitjs/store-redis";

const url = process.env["OTPKIT_REDIS_URL"];

if (!url) {
  describe("redisStore", () => it.skip("set OTPKIT_REDIS_URL to run against Redis", () => {}));
} else {
  const client = new Redis(url);
  // A unique prefix per run, so the suite only ever deletes its own keys.
  const prefix = `otpkit-test:${process.pid}:${Date.now()}:`;

  async function deleteOwnKeys() {
    let cursor = "0";
    do {
      const [next, keys] = await client.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 500);
      if (keys.length) await client.del(...keys);
      cursor = next;
    } while (cursor !== "0");
  }

  afterAll(async () => {
    await deleteOwnKeys();
    await client.quit();
  });

  runStoreContract("redisStore", { create: () => redisStore(client, { prefix }), teardown: deleteOwnKeys });
}
