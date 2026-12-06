# Security policy

otpkit handles one-time passwords, so security reports get priority over feature work.

## Supported versions

| Version | Supported |
|---|---|
| Latest 0.x release | ✅ |
| Older releases | ❌ Upgrade to the latest release |

## Reporting a vulnerability

Do not open a public issue, pull request or discussion for a vulnerability.

Report it privately through GitHub: **Security** tab → **Report a vulnerability** (https://github.com/neerajroshan6/otpkit/security/advisories/new).

Include:

- the affected package and version
- what an attacker can do, and under which configuration
- steps or a minimal script to reproduce, using synthetic data only

You get an acknowledgement within 7 days. Confirmed issues are fixed in a new release and disclosed through a GitHub security advisory, with credit if you want it.

## Scope

In scope: code in this repository and the packages published from it (`otpkit`, `@otpkitjs/*`). Examples: a code that verifies twice, a bypass of attempt limits, rate limits or tenant isolation, a code or recipient leaking into logs, events or responses, or an API key check that can be skipped.

Out of scope: vulnerabilities in your own provider adapters or deployment, missing rate limiting in front of `@otpkitjs/server` beyond what it documents, and reports from automated scanners without a demonstrated impact.

## Deployment notes

- Load `secret` and API keys from environment variables or a secrets manager. The server config holds API key hashes only.
- Keep `@otpkitjs/client` on servers. It holds an API key and refuses to run in browsers or React Native.
- Store TOTP secrets encrypted at rest. `@otpkitjs/totp` never persists them.
- Set `trustProxy` only when the server sits behind a proxy you control.
