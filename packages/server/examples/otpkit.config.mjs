// Example config for `otpkit-server start --config ./otpkit.config.mjs`.
// Every secret comes from the environment; nothing secret lives in this file.
import { defineConfig } from "@otpkitjs/server";

const required = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

async function store() {
  if (process.env.REDIS_URL) {
    const { Redis } = await import("ioredis");
    const { redisStore } = await import("@otpkitjs/store-redis");
    return redisStore(new Redis(process.env.REDIS_URL));
  }
  if (process.env.DATABASE_URL) {
    const { Sequelize } = await import("sequelize");
    const { sequelizeStore } = await import("@otpkitjs/store-sequelize");
    const s = sequelizeStore(new Sequelize(process.env.DATABASE_URL, { logging: false }));
    setInterval(() => s.cleanup().catch(console.error), 10 * 60 * 1000).unref();
    return s;
  }
  const { memoryStore } = await import("@otpkitjs/store-memory");
  return memoryStore();
}

async function smsProvider() {
  // Replace with a real SMS provider adapter for production.
  const { consoleProvider } = await import("@otpkitjs/provider-console");
  return consoleProvider();
}

export default defineConfig({
  otp: {
    store: await store(),
    providers: { sms: await smsProvider() },
    secret: required("OTPKIT_SECRET"),
    policy: {
      templates: { default: "Your verification code is {{code}}. It is valid for {{ttlMin}} minutes." },
    },
  },
  // One entry per calling app. Generate with: npx otpkit-server gen-key
  apiKeys: [{ id: "main-app", keyHash: required("OTPKIT_API_KEY_HASH"), tenantId: "default" }],
  port: Number(process.env.PORT ?? 3000),
  metrics: process.env.OTPKIT_METRICS_TOKEN ? { token: process.env.OTPKIT_METRICS_TOKEN } : true,
  trustProxy: process.env.TRUST_PROXY === "true",
});
