import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createOtpService, type OtpEventListener, type OtpKitConfig } from "@otpkitjs/core";
import { prometheusMetrics } from "@otpkitjs/metrics-prometheus";
import type { FastifyInstance } from "fastify";
import type { ApiKey } from "./auth.js";
import { buildServer, type ServerOptions } from "./app.js";

/** Shape of the default export of an `otpkit.config.mjs` file. */
export interface ServerConfig {
  /** Passed to `createOtpService`; bring any store and providers. */
  otp: OtpKitConfig;
  apiKeys: ApiKey[];
  port?: number;
  host?: string;
  /** Enables Prometheus metrics on GET /metrics. Default true. */
  metrics?: boolean | { tenantLabel?: boolean; token?: string };
  docs?: boolean;
  trustProxy?: ServerOptions["trustProxy"];
  logger?: boolean;
}

export function defineConfig(config: ServerConfig): ServerConfig {
  return config;
}

export async function loadConfig(path: string): Promise<ServerConfig> {
  const mod = (await import(pathToFileURL(resolve(path)).href)) as { default?: ServerConfig };
  if (!mod.default) throw new Error(`${path} must have a default export`);
  return mod.default;
}

/** Builds the service and server from a config, wiring metrics into otp events. */
export async function serverFromConfig(config: ServerConfig): Promise<FastifyInstance> {
  const metricsOpt = config.metrics ?? true;
  const metrics = metricsOpt ? prometheusMetrics(typeof metricsOpt === "object" && metricsOpt.tenantLabel ? { tenantLabel: true } : {}) : undefined;
  const existing = config.otp.onEvent === undefined ? [] : Array.isArray(config.otp.onEvent) ? config.otp.onEvent : [config.otp.onEvent];
  const onEvent: OtpEventListener[] = metrics ? [...existing, metrics.onEvent] : existing;
  const otp = createOtpService({ ...config.otp, onEvent });
  const token = typeof metricsOpt === "object" ? metricsOpt.token : undefined;

  return buildServer({
    otp,
    apiKeys: config.apiKeys,
    ...(metrics ? { metricsRegistry: metrics.registry } : {}),
    ...(token ? { metricsToken: token } : {}),
    ...(config.docs === undefined ? {} : { docs: config.docs }),
    ...(config.trustProxy === undefined ? {} : { trustProxy: config.trustProxy }),
    ...(config.logger === undefined ? {} : { logger: config.logger }),
  });
}
