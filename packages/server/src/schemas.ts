// JSON Schemas for request validation; @fastify/swagger turns them into the OpenAPI spec.

const channel = { type: "string", minLength: 1, maxLength: 32, examples: ["sms"] } as const;
const purpose = { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-zA-Z0-9_.-]+$", examples: ["login"] } as const;
const recipient = { type: "string", minLength: 3, maxLength: 254, description: "Phone number or email", examples: ["9000000001"] } as const;
const requestId = { type: "string", minLength: 1, maxLength: 64, examples: ["3f1c2a9e-7b4d-4c1e-9a55-2d6f0b8e1c11"] } as const;
const clientIp = {
  type: "string",
  maxLength: 45,
  description: "End user's IP, for per-IP rate limits. Pass it from your backend; the server's own peer is your backend.",
  examples: ["203.0.113.7"],
} as const;

const reference = {
  type: "string",
  minLength: 1,
  maxLength: 30,
  pattern: "^[^\\r\\n]+$",
  description: "Fills {{reference}} in the message, e.g. a transaction number. Sent in the SMS body, so never personal data.",
  examples: ["TXN-4F2A"],
} as const;

const error = {
  type: "object",
  required: ["error", "message"],
  properties: {
    error: { type: "string", examples: ["RATE_LIMITED"] },
    message: { type: "string" },
    retryAfterSec: { type: "integer" },
  },
} as const;

const sendResult = {
  type: "object",
  required: ["requestId", "expiresAt", "resendAvailableAt"],
  properties: {
    requestId,
    messageId: { type: "string" },
    expiresAt: { type: "integer", description: "Epoch milliseconds" },
    resendAvailableAt: { type: "integer", description: "Epoch milliseconds" },
  },
} as const;

const secured = [{ apiKey: [] }];
const errors = { 400: error, 401: error, 404: error, 429: error, 502: error };

export const sendSchema = {
  tags: ["otp"],
  summary: "Generate and send a code",
  security: secured,
  body: {
    type: "object",
    additionalProperties: false,
    required: ["recipient", "channel", "purpose"],
    properties: { recipient, channel, purpose, clientIp, reference },
  },
  response: { 201: sendResult, ...errors },
} as const;

export const verifySchema = {
  tags: ["otp"],
  summary: "Verify a code",
  description: "Returns 200 for both outcomes. Show end users one generic message for every failure reason.",
  security: secured,
  body: {
    type: "object",
    additionalProperties: false,
    required: ["requestId", "code", "purpose"],
    properties: { requestId, code: { type: "string", minLength: 1, maxLength: 12, examples: ["123456"] }, purpose },
  },
  response: {
    200: {
      type: "object",
      required: ["ok"],
      properties: {
        ok: { type: "boolean" },
        reason: { type: "string", enum: ["not_found", "invalid", "too_many_attempts", "purpose_mismatch"] },
        attemptsLeft: { type: "integer" },
      },
    },
    ...errors,
  },
} as const;

export const resendSchema = {
  tags: ["otp"],
  summary: "Send a new code for an existing request",
  description: "Requires the original recipient. The previous code stops working.",
  security: secured,
  body: {
    type: "object",
    additionalProperties: false,
    required: ["requestId", "recipient"],
    properties: { requestId, recipient, clientIp, reference },
  },
  response: { 200: sendResult, ...errors },
} as const;

export const deliverySchema = {
  tags: ["webhooks"],
  summary: "Delivery-status webhook for a provider",
  description: "Called by the SMS/email provider. No API key; the provider's parser verifies its signature.",
  params: { type: "object", required: ["provider"], properties: { provider: { type: "string", maxLength: 64 } } },
  response: {
    200: { type: "object", required: ["received"], properties: { received: { type: "integer" } } },
    401: error,
    404: error,
  },
} as const;

export const healthSchema = {
  tags: ["ops"],
  summary: "Liveness check",
  response: { 200: { type: "object", required: ["status"], properties: { status: { type: "string", examples: ["ok"] } } } },
} as const;

const viewStatus = { type: "string", enum: ["sent", "verified", "failed", "locked", "expired", "send_failed", "blocked"] } as const;

// Admin routes stay out of the public OpenAPI spec.
export const adminListSchema = {
  hide: true,
  querystring: {
    type: "object",
    additionalProperties: false,
    properties: {
      tenantId: { type: "string", minLength: 1, maxLength: 64 },
      purpose: { type: "string", minLength: 1, maxLength: 64 },
      status: viewStatus,
      from: { type: "integer", minimum: 0 },
      to: { type: "integer", minimum: 0 },
      recipient: { type: "string", minLength: 3, maxLength: 254 },
      reference: { type: "string", minLength: 1, maxLength: 64 },
      page: { type: "integer", minimum: 1 },
      pageSize: { type: "integer", minimum: 1, maximum: 100 },
    },
  },
} as const;

export const adminRevealSchema = {
  hide: true,
  params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } },
  body: {
    type: "object",
    additionalProperties: false,
    required: ["reason"],
    properties: { reason: { type: "string", minLength: 10, maxLength: 500 } },
  },
} as const;
