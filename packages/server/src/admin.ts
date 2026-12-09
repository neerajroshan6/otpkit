import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { OtpLogQuery, OtpLogViewStatus, OtpService } from "@otpkitjs/core";
import { bearerToken, findApiKey, type ApiKey } from "./auth.js";
import { ADMIN_CSS, ADMIN_HTML, ADMIN_JS } from "./admin-assets.js";
import { adminListSchema, adminRevealSchema } from "./schemas.js";

declare module "fastify" {
  interface FastifyRequest {
    adminKey?: ApiKey;
  }
}

type ListQuery = {
  tenantId?: string;
  purpose?: string;
  status?: OtpLogViewStatus;
  from?: number;
  to?: number;
  recipient?: string;
  reference?: string;
  page?: number;
  pageSize?: number;
};

// Page assets load only from this server and cannot be framed.
const PAGE_HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

/**
 * Request log dashboard at /admin and its JSON API at /admin/api. Every API
 * call needs an admin key; a key with a tenantId sees only that tenant.
 */
export function registerAdmin(app: FastifyInstance, otp: OtpService, adminKeys: readonly ApiKey[]): void {
  app.decorateRequest("adminKey", undefined);

  async function requireAdminKey(req: FastifyRequest, reply: FastifyReply) {
    const token = bearerToken(req.headers.authorization);
    const key = token ? findApiKey(adminKeys, token) : undefined;
    if (!key) return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing or invalid admin key" });
    req.adminKey = key;
    req.log.info({ adminKey: key.id }, "admin authenticated");
  }

  const page = (type: string, body: string) => async (_req: FastifyRequest, reply: FastifyReply) => reply.headers(PAGE_HEADERS).type(type).send(body);
  app.get("/admin", { schema: { hide: true } }, page("text/html; charset=utf-8", ADMIN_HTML));
  app.get("/admin/app.js", { schema: { hide: true } }, page("text/javascript; charset=utf-8", ADMIN_JS));
  app.get("/admin/app.css", { schema: { hide: true } }, page("text/css; charset=utf-8", ADMIN_CSS));

  app.get<{ Querystring: ListQuery }>("/admin/api/requests", { schema: adminListSchema, onRequest: requireAdminKey }, async (req, reply) => {
    const pinned = req.adminKey!.tenantId;
    if (pinned && req.query.tenantId && req.query.tenantId !== pinned)
      return reply.code(403).send({ error: "FORBIDDEN", message: "this admin key is limited to another tenant" });
    const query: OtpLogQuery = { ...req.query };
    if (pinned) query.tenantId = pinned;
    return reply.header("cache-control", "no-store").send({ ...(await otp.listRequests(query)), tenantLocked: !!pinned });
  });

  app.post<{ Params: { id: string }; Body: { reason: string } }>(
    "/admin/api/requests/:id/reveal",
    { schema: adminRevealSchema, onRequest: requireAdminKey },
    async (req, reply) => {
      const key = req.adminKey!;
      const recipient = await otp.revealRecipient({
        id: req.params.id,
        reason: req.body.reason,
        revealedBy: `admin-key:${key.id}`,
        ...(key.tenantId ? { tenantId: key.tenantId } : {}),
      });
      return reply.header("cache-control", "no-store").send({ recipient });
    },
  );
}
