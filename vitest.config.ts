import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const pkg = (p: string) => fileURLToPath(new URL(`./packages/${p}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run against sources, so no build step is needed first.
    alias: {
      "@otpkit/store-tests": pkg("store-tests"),
      "@otpkit/store-memory": pkg("store-memory"),
      "@otpkit/store-redis": pkg("store-redis"),
      "@otpkit/store-sequelize": pkg("store-sequelize"),
      "@otpkit/provider-console": pkg("provider-console"),
      "@otpkit/totp": pkg("totp"),
      "@otpkit/metrics-prometheus": pkg("metrics-prometheus"),
      "@otpkit/server": pkg("server"),
      "@otpkit/client": pkg("client"),
      otpkit: pkg("core"),
    },
  },
  test: {
    include: ["packages/*/test/**/*.test.ts"],
  },
});
