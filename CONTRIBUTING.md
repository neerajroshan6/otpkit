# Contributing

```bash
npm install
npm test          # vitest, runs against sources; Redis/Postgres suites skip
docker compose up -d && npm run test:db   # includes Redis and Postgres suites
npm run typecheck
npm run build
```

## Releasing

Every user-facing change needs a changeset:

```bash
npx changeset        # pick bump type, write one line for the CHANGELOG
git add .changeset && git commit -m "feat: ..."
```

All packages share one version (`fixed` group), so a bump to any package releases all of them together.

On push to `main`, the Release workflow opens a "Version Packages" PR with bumped versions and CHANGELOGs. Merging it publishes to npm with provenance and creates GitHub releases. Nobody publishes from a laptop.

Publishing uses npm trusted publishing: each package on npmjs.com trusts `.github/workflows/release.yml` in this repo, and the workflow authenticates through GitHub OIDC. There is no npm token in the repo or its secrets. npm accepts a trusted publisher only for a package that already exists, so a new package needs one manual `npm publish --access public` by an npm owner with 2FA, then the trusted publisher setting on npmjs.com, before the workflow can release it.

While on 0.x, a `minor` changeset is a breaking change and `patch` is everything else.

Use synthetic data only in tests and examples (e.g. `9000000001`, `user@example.com`, `203.0.113.x`).

## Adding a store

1. Create `packages/store-<name>` with the same `package.json` shape as `store-memory`. Put the database client in `peerDependencies`, never `dependencies`.
2. Export a factory that takes an existing client, e.g. `redisStore(client, { prefix })`. Do not open connections inside the adapter.
3. Implement `OtpStore` from `@otpkitjs/core`:

   | Method | Requirement |
   |---|---|
   | `save(record, ttlSec)` | Upsert. The record must stop being readable after `ttlSec`. |
   | `get(tenantId, requestId)` | `null` when missing or expired. |
   | `incrementAttempts` | Atomic. Returns the new count, `null` when missing. |
   | `consume` | Atomic delete. Returns `true` for exactly one caller. |
   | `replace(record, ttlSec, expectedResendCount)` | Atomic compare-and-swap: writes only if the record exists and its `resendCount` matches. Resets the TTL. `true` for exactly one caller. |
   | `hit(key, windowSec)` | Fixed-window counter. Atomic. |

   Typical atomic primitives: Redis `INCR` / `DEL` / Lua scripts, SQL `UPDATE ... RETURNING` / conditional `UPDATE ... WHERE` / `DELETE ... RETURNING`, MongoDB `findOneAndUpdate` with `$inc`, DynamoDB `UpdateItem ADD` with a condition expression.

4. Run the contract suite:

   ```ts
   import { runStoreContract } from "@otpkitjs/store-tests";
   runStoreContract("redisStore", { create: () => redisStore(client), teardown: () => client.flushdb() });
   ```

   An adapter that fails any contract test will not be merged. The suite checks TTL expiry, tenant isolation, atomic attempts, single-use consume and compare-and-swap replace under concurrency, which the core's security guarantees depend on.

5. Breaking changes to the `OtpStore` interface need a major version bump of all packages.
