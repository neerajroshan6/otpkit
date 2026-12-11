# otpkit

Secure, configurable one-time passwords for Node.js. Bring your own storage (Redis, Postgres, memory, ...) and delivery provider (SMS, email, WhatsApp, ...).

Use it two ways:

- **Library:** `createOtpService()` inside your Node app.
- **Microservice:** run `@otpkitjs/server` and call its REST API from any language, or from Node with `@otpkitjs/client`.

```bash
npm i @otpkitjs/core @otpkitjs/store-memory @otpkitjs/provider-console
```

For production, swap `store-memory` for `store-redis` or `store-sequelize` (see [Stores](#stores)).

```ts
import { createOtpService } from "@otpkitjs/core";
import { memoryStore } from "@otpkitjs/store-memory";
import { consoleProvider } from "@otpkitjs/provider-console";

const otp = createOtpService({
  store: memoryStore(),
  providers: { sms: consoleProvider() },
  secret: process.env.OTP_SECRET!, // 32+ bytes, from env or a secrets manager
});

const { requestId } = await otp.send({ recipient: "9000000001", channel: "sms", purpose: "login", ip: req.ip });
const result = await otp.verify({ requestId, code: "123456", purpose: "login" });
if (!result.ok) console.log(result.reason); // "invalid" | "not_found" | "too_many_attempts" | "purpose_mismatch"
```

## Why otpkit

Most OTP code stores the code in plain text, compares it with `===`, and leaves rate limits for later. otpkit handles the parts that are easy to get wrong:

- **Nothing readable at rest.** Codes and recipients are stored as HMAC-SHA256 only. The optional request log keeps a masked number (`******0001`) and, if you configure a key, an encrypted copy. A database dump reveals no codes and no plain phone numbers.
- **Abuse limits built in.** Per-recipient and per-IP rate limits, attempt limits, resend cooldowns, single-use codes and constant-time comparison are on by default.
- **Storage you already run.** Redis, Postgres, MySQL or MariaDB. Every store passes the same concurrency test suite.
- **Any provider.** An SMS, email or WhatsApp provider is one `send` function, with fallback to a second provider.
- **India ready.** DLT template IDs, the TRAI draft OTP SMS format with a strict check, and encrypted storage with an audited reveal for DPDP Act 2023 data minimisation. See [TRAI OTP SMS format](#india-trai-otp-sms-format-draft) and [Encrypting personal data](#encrypting-personal-data).
- **Library or service.** Call it in-process, or run `@otpkitjs/server` with API keys, OpenAPI, Prometheus metrics and a request log dashboard.

Releases are published from GitHub Actions with npm provenance, so each package version links to the commit and workflow that built it.

## Packages

| Package | Purpose |
|---|---|
| `@otpkitjs/core` | Core: generate, hash, verify, attempts, resend, rate limits. No runtime dependencies. |
| `@otpkitjs/store-redis` | Redis store via `ioredis` (Redis 6+, Valkey, ElastiCache, Upstash) |
| `@otpkitjs/store-sequelize` | SQL store via Sequelize 6 (Postgres, MySQL, MariaDB) |
| `@otpkitjs/store-memory` | In-process store for development and tests. Not for production. |
| `@otpkitjs/store-tests` | Contract test suite every store adapter must pass |
| `@otpkitjs/provider-console` | Prints messages instead of sending; refuses to run in production |
| `@otpkitjs/totp` | RFC 6238 TOTP for authenticator apps, with replay protection |
| `@otpkitjs/metrics-prometheus` | Prometheus counters from otpkit events |
| `@otpkitjs/server` | REST microservice: API keys, OpenAPI, delivery webhooks, `/metrics`, Docker |
| `@otpkitjs/client` | Typed server-to-server client for `@otpkitjs/server` |

Every store passes the same contract test suite: TTL expiry, tenant isolation, atomic attempt counting, single-use consume and compare-and-swap replace under concurrency.

## Stores

### Redis

```bash
npm i @otpkitjs/core @otpkitjs/store-redis ioredis
```

```ts
import { Redis } from "ioredis";
import { redisStore } from "@otpkitjs/store-redis";

const store = redisStore(new Redis(process.env.REDIS_URL!), { prefix: "otpkit:" });
```

Records are hashes with a TTL, so Redis expires them on its own.

### Sequelize (Postgres, MySQL, MariaDB)

```bash
npm i @otpkitjs/core @otpkitjs/store-sequelize
```

Create the tables in a migration:

```js
// migrations/20260101000000-create-otpkit-tables.js
const { createOtpkitTables, dropOtpkitTables } = require("@otpkitjs/store-sequelize");

module.exports = {
  up: (queryInterface) => createOtpkitTables(queryInterface),
  down: (queryInterface) => dropOtpkitTables(queryInterface),
};
```

```ts
import { sequelizeStore } from "@otpkitjs/store-sequelize";

const store = sequelizeStore(sequelize); // your existing Sequelize instance

// SQL has no native TTL: purge expired rows on a schedule (e.g. every 10 minutes).
setInterval(() => store.cleanup().catch(console.error), 10 * 60 * 1000);
```

Reads already ignore expired rows, so a missed cleanup never lets an expired code verify; it only leaves rows to delete. Table names are configurable with `{ requestsTable, countersTable }`.

## TOTP (authenticator apps)

```ts
import { generateTotpSecret, totpKeyUri, createTotpVerifier } from "@otpkitjs/totp";

const secret = generateTotpSecret(); // store encrypted at rest, per user
const uri = totpKeyUri({ secret, issuer: "Acme", account: "user@example.com" }); // render as a QR code

const totp = createTotpVerifier({ store }); // any otpkit store
const result = await totp.verify({ subject: userId, secret, token: "123456" });
// { ok: true } | { ok: false, reason: "invalid" | "replayed" | "too_many_attempts" }
```

SHA1/SHA256/SHA512, 6-8 digits, ±1 step of clock drift by default. A token cannot be used twice, and each subject gets 10 verify calls per 5 minutes. Verified against the RFC 6238 test vectors.

## Events and metrics

`onEvent` receives `sent`, `provider_failed`, `send_failed`, `rate_limited`, `verified`, `verify_failed` and `delivery` events. Events never carry codes or recipients. A listener that throws is logged and never breaks the OTP flow.

```ts
import { prometheusMetrics } from "@otpkitjs/metrics-prometheus";

const metrics = prometheusMetrics(); // or { registry: promClient.register, tenantLabel: true }
const otp = createOtpService({ ...config, onEvent: [metrics.onEvent, auditLog] });
// expose metrics.registry.metrics() on your /metrics route
```

Counters: `otpkit_sent_total`, `otpkit_send_failed_total`, `otpkit_provider_failures_total`, `otpkit_rate_limited_total`, `otpkit_verify_total{result}`, `otpkit_delivery_total{status}`.

Verify success rate:

```promql
sum(rate(otpkit_verify_total{result="ok"}[5m])) / sum(rate(otpkit_verify_total[5m]))
```

## Delivery reports

Providers can return `{ messageId }` from `send` and implement `parseDeliveryReport`, which must verify the provider's webhook signature. Pass inbound webhooks to `otp.handleDeliveryReport(providerName, { headers, body, rawBody })`; each report is emitted as a `delivery` event. `@otpkitjs/server` exposes this at `POST /v1/webhooks/delivery/:provider`.

## Microservice: `@otpkitjs/server`

```bash
npm i @otpkitjs/server @otpkitjs/store-redis ioredis
npx otpkit-server gen-key            # prints apiKey (give to the caller) and keyHash (put in config)
cp node_modules/@otpkitjs/server/examples/otpkit.config.mjs .
OTPKIT_SECRET=... OTPKIT_API_KEY_HASH=... REDIS_URL=... npx otpkit-server start
```

The config file is plain JavaScript, so it can use any store or provider. Secrets come from the environment; the config holds only API key hashes.

| Endpoint | Auth | Purpose |
|---|---|---|
| `POST /v1/otp/send` | API key | Send a code (201) |
| `POST /v1/otp/verify` | API key | Verify a code; always 200 with `{ ok, reason? }` |
| `POST /v1/otp/resend` | API key | New code for an existing request |
| `POST /v1/webhooks/delivery/:provider` | Provider signature | Delivery-status webhook |
| `GET /health` | none | Liveness |
| `GET /metrics` | optional token | Prometheus |
| `GET /openapi.json` | none | OpenAPI 3 spec |
| `GET /admin` | admin key (entered in the page) | Request log dashboard, when `adminKeys` is set |
| `GET /admin/api/requests`, `POST /admin/api/requests/:id/reveal` | admin key | Dashboard data; not in the OpenAPI spec |

- Each API key is bound to one tenant. Callers cannot pick another tenant.
- Your backend calls this server, so pass the end user's IP as `clientIp` for per-IP rate limits.
- Errors are `{ error, message, retryAfterSec? }`: 400 invalid input, 401 bad key, 404 not found, 429 rate limits (with `Retry-After`), 502 provider failure.
- Unknown body fields are rejected. API keys are checked before the body is parsed.
- Set `trustProxy` behind a load balancer.

The package ships `openapi.json` and `otpkit.postman_collection.json` (variables `baseUrl`, `apiKey`), generated from the route schemas; CI fails if they drift. A `Dockerfile` installs the server with both stores; mount your config at `/app/otpkit.config.mjs`.

### Client

```ts
import { createOtpClient, OtpClientError } from "@otpkitjs/client";

const client = createOtpClient({ baseUrl: process.env.OTPKIT_URL!, apiKey: process.env.OTPKIT_API_KEY! });
const { requestId } = await client.send({ recipient, channel: "sms", purpose: "login", clientIp: req.ip });
const result = await client.verify({ requestId, code, purpose: "login" });
```

Errors are `OtpClientError` with `status`, `code` (`RATE_LIMITED`, `RESEND_COOLDOWN`, `UNAUTHORIZED`, `TIMEOUT`, `NETWORK`, ...) and `retryAfterSec`.

**Server-side only.** The client holds an API key, so it refuses to run in a browser or React Native. Mobile and web apps call your own backend, and your backend calls otpkit. Shipping the key in an app lets anyone extract it and send SMS at your cost.

## Security defaults

- Codes come from `crypto.randomInt`.
- Only an HMAC-SHA256 of the code is stored, bound to tenant, request ID and purpose. A login code cannot verify a password reset.
- Recipients are stored as HMACs only. Logs carry masked recipients (`******0001`) and never the code.
- Comparison is constant time (`crypto.timingSafeEqual`).
- A code works once. Concurrent verifies of the same code: exactly one succeeds.
- `maxAttempts` wrong codes delete the request.
- Rate limits per recipient + purpose and per IP stop SMS pumping. Set `policy.phone` so that `9000000001`, `09000000001` and `+919000000001` count as one recipient.
- Resend checks cooldown and `maxResends`, needs the original recipient, and invalidates the previous code. Concurrent resends send one SMS, and a resend never revives a request that was already verified.
- Resend returns the same `NOT_FOUND` error for a missing request and a wrong recipient.

## Configuration

```ts
createOtpService({
  store,
  providers: {
    sms: [primarySms, backupSms], // tried in order until one succeeds
    email: smtpProvider,
  },
  secret,
  policy: {
    length: 6,                 // 4..12
    type: "numeric",           // or "alphanumeric" (no 0/O/1/I/L)
    ttlSec: 300,
    maxAttempts: 5,
    resendCooldownSec: 30,
    maxResends: 3,
    perRecipient: { max: 5, windowSec: 3600 },
    perIp: { max: 20, windowSec: 3600 },
    phone: { countryCode: "91", nationalLength: 10 }, // off by default; see Phone numbers
    templates: {
      default: "Your verification code is {{code}}. It is valid for {{ttlMin}} minutes.",
      login: (ctx) => `${ctx.code} is your login code`,
    },
  },
  // Per-tenant overrides, merged over `policy`.
  resolvePolicy: async (tenantId) => loadTenantPolicy(tenantId),
  logger, // { info, warn, error }
});
```

Values above are the defaults. Every method takes an optional `tenantId` (default `"default"`); stores keep tenants isolated.

### Errors

`send` and `resend` throw `OtpError` with a `code`: `INVALID_CONFIG` (including a template that fails `trai` strict mode), `INVALID_INPUT`, `CHANNEL_NOT_CONFIGURED`, `RATE_LIMITED`, `RESEND_COOLDOWN`, `RESEND_LIMIT`, `NOT_FOUND`, `PROVIDER_FAILED`. `RATE_LIMITED` and `RESEND_COOLDOWN` include `retryAfterSec`. `verify` never throws for a wrong code; it returns `{ ok: false, reason }`.

Show end users one generic message for every verify failure, so responses do not reveal which requests exist.

### Phone numbers

Without `policy.phone`, otpkit uses a phone number as typed, apart from trimming spaces at the ends. `9000000001` and `+919000000001` then hash differently, so each format gets its own per-recipient rate limit. Set `phone` to normalize every phone recipient to E.164 before hashing, rate limiting, logging and sending:

```ts
policy: { phone: { countryCode: "91", nationalLength: 10 } }
// "9000000001", "09000000001", "919000000001", "+91 90000-00001" and "00919000000001" all become "+919000000001"
```

- Numbers from other countries pass through in `+` or `00` form. Anything that is not a valid number is refused with `INVALID_INPUT` before anything is stored or sent.
- Providers receive the E.164 form. Check that your SMS gateway accepts `+91...`, or strip the prefix in the provider.
- Requests sent before you turn it on were hashed with the old form: resend for them returns `NOT_FOUND` until they expire, and request log entries from before match only the old form in searches.
- `normalizePhone(value, { countryCode, nationalLength })` is exported for your own lookups.

### India: TRAI OTP SMS format (draft)

A TRAI draft direction (September 2026, Annexure A, circulated via BSE Clearing notice 20260925-2) lists what every OTP SMS must carry: the brand, the specific purpose ("OTP verification" is too generic), the validity, and a do-not-share advisory. A transaction OTP must also carry details such as a reference number. Promotional content is not allowed. The draft is not in force and sets no start date; once it starts, existing templates get 60 days.

```ts
import { TRAI_TEMPLATES, checkTraiTemplate } from "@otpkitjs/core";

policy: {
  brand: "ExampleCo",                                   // {{brand}}; match your SMS header
  purposeLabels: { payment: "payment confirmation" },   // {{purposeLabel}}; defaults to the purpose
  templates: { default: TRAI_TEMPLATES.transaction },
  trai: { mode: "strict", kind: "transaction" },        // or mode "warn", kind "service"
}

await otp.send({ recipient, channel: "sms", purpose: "payment", reference: "TXN-4F2A" });
// ExampleCo: Your payment confirmation OTP is 482913. Ref: TXN-4F2A. This OTP is valid for 5 minutes. Do not share this OTP with anyone.
```

- `trai` is off when unset. `warn` logs each problem once per tenant and purpose; `strict` throws `INVALID_CONFIG` for a failing template and `INVALID_INPUT` for a transaction OTP without `reference`, before anything is stored or sent.
- The check renders the template (string or function) with sample values, so literal brand and purpose text pass too.
- `reference` is 1 to 30 characters on one line, the usual DLT variable limit. It goes into the SMS body: never pass personal data. Resend does not store it; pass it again.
- `checkTraiTemplate({ template, kind, purpose, purposeLabel, brand, ttlMin })` returns the list of problems, for a CI or startup check.
- Register the rendered text as a DLT template tagged OTP; operators would reject non-compliant OTP templates under the draft.

## Encrypting personal data

otpkit stores codes and recipients as HMACs only. When your app must keep a phone number or email it can read back later, `createFieldCipher` encrypts it with AES-256-GCM and gives an HMAC blind index for lookups:

```ts
import { createFieldCipher } from "@otpkitjs/core";

const pii = createFieldCipher({
  keys: { v1: process.env.PII_KEY_V1! },   // 32 bytes, base64: openssl rand -base64 32
  currentKeyId: "v1",
  indexSecret: process.env.PII_INDEX_SECRET!, // at least 32 bytes, separate from the keys
});

const mobileEnc = pii.encrypt(mobile, "leads.mobile");    // ofc1.v1.<iv>.<tag>.<ciphertext>
const mobileHmac = pii.blindIndex(mobile, "mobile");      // store and query this column
pii.decrypt(mobileEnc, "leads.mobile");                   // only where the plain value is needed
```

- `context` is bound as associated data: a value copied to another column fails to decrypt.
- Rotation: add the new key, switch `currentKeyId`, keep the old key, and re-encrypt rows where `needsReencrypt(token)` is true.
- The blind index is deterministic by design, so it reveals which rows share a value. Its secret cannot rotate without recomputing every index.
- Load keys from a secrets manager; otpkit never logs them.

## Request log and admin dashboard

The OTP store deletes a request once it is verified or expires. To keep a history for support and audits, add a request log:

```ts
import { memoryLogStore } from "@otpkitjs/store-memory";          // tests and local runs
import { sequelizeLogStore } from "@otpkitjs/store-sequelize";    // production

createOtpService({
  // ...store, providers, secret
  requestLog: {
    store: sequelizeLogStore(sequelize),
    cipher: pii,          // optional createFieldCipher(); enables exact recipient search and reveal
    allowReveal: true,    // optional, default false; needs cipher
    retentionDays: 90,    // default 90
  },
});

const page = await otp.listRequests({ tenantId: "acme", status: "locked", from: Date.now() - 86_400_000 });
// { entries: [{ id, requestId, recipientMasked: "******0001", status, sends, wrongAttempts, canReveal, ... }], total, summary, page, pageSize, from, to }
const recipient = await otp.revealRecipient({ id, reason: "Member reports no SMS received", revealedBy: "support:42" });
const deleted = await otp.purgeRequestLog(); // entries older than retentionDays
```

- One entry per request: `sent`, `verified`, `failed`, `locked`, `send_failed`, `blocked` (rate limited, at most one entry per recipient and purpose per window). Lists also show `expired` for unverified entries past their expiry.
- Entries hold the masked recipient, its blind index and its ciphertext (with `cipher`), never the plain recipient and never the code. Without `cipher`, recipient search matches the mask only.
- `revealRecipient` needs a reason of 10 to 500 characters and writes an audit row (who, why, when) to the log store before it returns the value. Pass `tenantId` to restrict a reveal to one tenant.
- Log writes never fail an OTP flow: a log store error is logged and the send or verify carries on.
- The log store is separate from the OTP store, so a Redis OTP store can log to Sequelize. Create the tables in a migration with `createOtpkitLogTables(queryInterface)` (`otpkit_request_logs`, `otpkit_reveal_audits`). There is no Redis log store yet.
- Call `purgeRequestLog()` on a schedule. Under India's DPDP Act 2023, keep the retention no longer than your stated purpose needs.

### Dashboard in `@otpkitjs/server`

```js
export default defineConfig({
  otp: { /* ... */ requestLog: { store, cipher, allowReveal: true } },
  apiKeys: [{ id: "app", keyHash: required("OTPKIT_API_KEY_HASH"), tenantId: "acme" }],
  adminKeys: [{ id: "ops", keyHash: required("OTPKIT_ADMIN_KEY_HASH") }], // add tenantId to pin a key to one tenant
  requestLogPurgeMinutes: 60, // default 60
});
```

Open `/admin`, paste an admin key (from `npx otpkit-server gen-key`), and filter by tenant, purpose, status, date range, recipient or reference. Rows expand to show request details; Reveal asks for a reason and hides the number again after 60 seconds.

- Admin keys must differ from API keys, and API keys do not open the dashboard. `adminKeys` needs `otp.requestLog`.
- The key stays in the tab's memory only. The page loads no third-party code and is served with a strict Content-Security-Policy, `frame-ancestors 'none'` and `Cache-Control: no-store`.
- A reveal is audited as `admin-key:<id>`. Give each person their own admin key so the audit names them.
- Keep `/admin` on an internal network or behind your VPN or SSO proxy; do not expose it to the internet.

## Writing a provider

```ts
import type { OtpProvider } from "@otpkitjs/core";

export const mySms: OtpProvider = {
  name: "my-sms",
  async send({ to, body }) {
    await gateway.send({ to, text: body }); // throw on failure so fallback providers run
  },
};
```

India: SMS through Indian operators needs DLT-registered templates. Set `policy.templates` to match the registered text exactly.

## Writing a store

See [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-store).

## Security policy

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Do not open public issues for them.

## License

MIT © Neeraj Roshan
