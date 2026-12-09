---
"@otpkitjs/core": minor
"@otpkitjs/server": minor
"@otpkitjs/store-memory": minor
"@otpkitjs/store-sequelize": minor
"@otpkitjs/store-tests": minor
---

Add an optional request log: `requestLog` config with `listRequests`, `revealRecipient` (reason required, audited) and `purgeRequestLog` (90-day default retention). Recipients are stored masked, with optional encryption and a blind index. Add `memoryLogStore`, `sequelizeLogStore` with `createOtpkitLogTables`, and `runLogStoreContract`. `@otpkitjs/server` gains `adminKeys` and a `/admin` dashboard to search requests and reveal a recipient.
