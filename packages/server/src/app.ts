import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import swagger from "@fastify/swagger";
import { OtpError, type OtpErrorCode, type OtpService } from "@otpkitjs/core";
import type { Registry } from "prom-client";
import { bearerToken, findApiKey, hashApiKey, type ApiKey } from "./auth.js";
import { deliverySchema, healthSchema, resendSchema, sendSchema, verifySchema } from "./schemas.js";
import { registerAdmin } from "./admin.js";
// Bundled at build time, so the spec always reports the published version.
import { version } from "../package.json";

export interface ServerOptions {
  otp: OtpService;
  apiKeys: readonly ApiKey[];
  /** Exposes GET /metrics from this registry. */
  metricsRegistry?: Registry;
  /** Bearer token required on /metrics; omit only when the port is not public. */
  metricsToken?: string;
  /** Serves GET /openapi.json. Default true. */
  docs?: boolean;
  /** Fastify trustProxy; set when behind a load balancer so request.ip is correct. */
  trustProxy?: boolean | string | string[] | number;
  /** Fastify logger. Default true. Request bodies are never logged. */
  logger?: boolean;
  /** Body size limit in bytes. Default 16 KiB. */
  bodyLimit?: number;
  /** Enables the /admin dashboard and its API; off when empty. Separate from apiKeys. */
  adminKeys?: readonly ApiKey[];
}

const STATUS: Record<OtpErrorCode, number> = {
  INVALID_CONFIG: 500,
  INVALID_INPUT: 400,
  CHANNEL_NOT_CONFIGURED: 400,
  RATE_LIMITED: 429,
  RESEND_COOLDOWN: 429,
  RESEND_LIMIT: 429,
  NOT_FOUND: 404,
  PROVIDER_FAILED: 502,
};

declare module "fastify" {
  interface FastifyRequest {
    tenantId: string;
    rawBody?: string;
  }
}

type SendBody = { recipient: string; channel: string; purpose: string; clientIp?: string; reference?: string };
type VerifyBody = { requestId: string; code: string; purpose: string };
type ResendBody = { requestId: string; recipient: string; clientIp?: string; reference?: string };

export async function buildServer(options: ServerOptions): Promise<FastifyInstance> {
  if (options.apiKeys.length === 0) throw new Error("at least one API key is required");
  const app = Fastify({
    logger: options.logger ?? true,
    trustProxy: options.trustProxy ?? false,
    bodyLimit: options.bodyLimit ?? 16 * 1024,
    // Rejects unknown fields instead of silently dropping them.
    ajv: { customOptions: { removeAdditional: false } },
  });
  const { otp } = options;

  app.decorateRequest("tenantId", "default");
  app.decorateRequest("rawBody", undefined);

  // Keeps the raw body for webhook signature checks; parses JSON and form posts.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    req.rawBody = body as string;
    try {
      done(null, (body as string).length ? JSON.parse(body as string) : {});
    } catch {
      done(Object.assign(new Error("invalid JSON body"), { statusCode: 400, code: "INVALID_INPUT" }));
    }
  });
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (req, body, done) => {
    req.rawBody = body as string;
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  if (options.docs ?? true) {
    await app.register(swagger, {
      openapi: {
        info: { title: "otpkit server", version, description: "One-time password service built on otpkit." },
        components: { securitySchemes: { apiKey: { type: "http", scheme: "bearer", description: "API key from `otpkit-server gen-key`" } } },
      },
    });
    app.get("/openapi.json", { schema: { hide: true } }, async () => app.swagger());
  }

  app.setErrorHandler((err: Error & { statusCode?: number; validation?: unknown; code?: string }, req, reply) => {
    if (err instanceof OtpError) {
      if (err.retryAfterSec !== undefined) reply.header("retry-after", String(err.retryAfterSec));
      const status = STATUS[err.code];
      if (status >= 500) req.log.error({ err }, "otp error");
      return reply.code(status).send({ error: err.code, message: err.message, ...(err.retryAfterSec === undefined ? {} : { retryAfterSec: err.retryAfterSec }) });
    }
    if (err.validation || (err.statusCode && err.statusCode < 500)) {
      return reply.code(err.statusCode ?? 400).send({ error: err.code === "FST_ERR_CTP_BODY_TOO_LARGE" ? "BODY_TOO_LARGE" : "INVALID_INPUT", message: err.message });
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send({ error: "INTERNAL", message: "internal error" });
  });

  // Runs in onRequest, before the body is read, so unauthenticated bodies are never parsed.
  async function requireApiKey(req: FastifyRequest, reply: FastifyReply) {
    const token = bearerToken(req.headers.authorization);
    const key = token ? findApiKey(options.apiKeys, token) : undefined;
    if (!key) return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing or invalid API key" });
    req.tenantId = key.tenantId ?? "default";
    req.log.info({ apiKey: key.id, tenantId: req.tenantId }, "authenticated");
  }

  app.get("/health", { schema: healthSchema }, async () => ({ status: "ok" }));

  app.post<{ Body: SendBody }>("/v1/otp/send", { schema: sendSchema, onRequest: requireApiKey }, async (req, reply) => {
    const { recipient, channel, purpose, clientIp, reference } = req.body;
    const res = await otp.send({ recipient, channel, purpose, tenantId: req.tenantId, ...(clientIp ? { ip: clientIp } : {}), ...(reference ? { reference } : {}) });
    return reply.code(201).send(res);
  });

  app.post<{ Body: VerifyBody }>("/v1/otp/verify", { schema: verifySchema, onRequest: requireApiKey }, async (req) => {
    const { requestId, code, purpose } = req.body;
    return otp.verify({ requestId, code, purpose, tenantId: req.tenantId });
  });

  app.post<{ Body: ResendBody }>("/v1/otp/resend", { schema: resendSchema, onRequest: requireApiKey }, async (req) => {
    const { requestId, recipient, clientIp, reference } = req.body;
    return otp.resend({ requestId, recipient, tenantId: req.tenantId, ...(clientIp ? { ip: clientIp } : {}), ...(reference ? { reference } : {}) });
  });

  app.post<{ Params: { provider: string } }>("/v1/webhooks/delivery/:provider", { schema: deliverySchema }, async (req, reply) => {
    try {
      const reports = await otp.handleDeliveryReport(req.params.provider, {
        headers: req.headers,
        body: req.body,
        ...(req.rawBody === undefined ? {} : { rawBody: req.rawBody }),
      });
      return { received: reports.length };
    } catch (err) {
      if (err instanceof OtpError) throw err;
      // Signature and parse failures: log the reason, return nothing useful to the caller.
      req.log.warn({ provider: req.params.provider, err: String(err) }, "delivery report rejected");
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "delivery report rejected" });
    }
  });

  if (options.adminKeys?.length) {
    if (options.adminKeys.some((admin) => options.apiKeys.some((api) => api.keyHash === admin.keyHash)))
      throw new Error("admin keys must differ from API keys");
    registerAdmin(app, otp, options.adminKeys);
  }

  if (options.metricsRegistry) {
    const registry = options.metricsRegistry;
    app.get("/metrics", { schema: { hide: true } }, async (req, reply) => {
      const presented = bearerToken(req.headers.authorization);
      const allowed = presented !== undefined && findApiKey([{ id: "metrics", keyHash: hashApiKey(options.metricsToken ?? "") }], presented);
      if (options.metricsToken && !allowed)
        return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing or invalid metrics token" });
      return reply.header("content-type", registry.contentType).send(await registry.metrics());
    });
  }

  return app;
}
