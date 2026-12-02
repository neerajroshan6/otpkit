#!/usr/bin/env node
import { generateApiKey, hashApiKey } from "./auth.js";
import { loadConfig, serverFromConfig } from "./config.js";

const USAGE = `Usage:
  otpkit-server start --config <path>   Start the server (default config: ./otpkit.config.mjs)
  otpkit-server gen-key                 Print a new API key and the hash to put in config
  otpkit-server openapi --config <path> Print the OpenAPI spec as JSON`;

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

async function main() {
  const command = process.argv[2];
  const configPath = arg("--config", process.env["OTPKIT_CONFIG"] ?? "./otpkit.config.mjs");

  if (command === "gen-key") {
    const key = generateApiKey();
    // The key goes to the caller's secrets manager; only the hash goes in config.
    console.log(JSON.stringify({ apiKey: key, keyHash: hashApiKey(key) }, null, 2));
    return;
  }

  if (command === "openapi") {
    const app = await serverFromConfig({ ...(await loadConfig(configPath)), logger: false });
    await app.ready();
    console.log(JSON.stringify(app.swagger(), null, 2));
    await app.close();
    return;
  }

  if (command === "start") {
    const config = await loadConfig(configPath);
    const app = await serverFromConfig(config);
    const close = async () => {
      await app.close();
      process.exit(0);
    };
    process.on("SIGTERM", close);
    process.on("SIGINT", close);
    await app.listen({ port: config.port ?? Number(process.env["PORT"] ?? 3000), host: config.host ?? "0.0.0.0" });
    return;
  }

  console.error(USAGE);
  process.exit(command ? 1 : 0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
