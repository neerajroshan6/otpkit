import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const pkg = (p: string) => fileURLToPath(new URL(`./packages/${p}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run against sources, so no build step is needed first.
    alias: {
      "@otpkitjs/store-tests": pkg("store-tests"),
      "@otpkitjs/store-memory": pkg("store-memory"),
      "@otpkitjs/store-redis": pkg("store-redis"),
      "@otpkitjs/store-sequelize": pkg("store-sequelize"),
      "@otpkitjs/provider-console": pkg("provider-console"),
      "@otpkitjs/totp": pkg("totp"),
      "@otpkitjs/metrics-prometheus": pkg("metrics-prometheus"),
      "@otpkitjs/server": pkg("server"),
      "@otpkitjs/client": pkg("client"),
      "@otpkitjs/core": pkg("core"),
    },
  },
  test: {
    include: ["packages/*/test/**/*.test.ts"],
  },
});
