# @otpkitjs/store-memory

## 0.2.1

## 0.2.0

### Minor Changes

- c6acb8c: Add an optional request log: `requestLog` config with `listRequests`, `revealRecipient` (reason required, audited) and `purgeRequestLog` (90-day default retention). Recipients are stored masked, with optional encryption and a blind index. Add `memoryLogStore`, `sequelizeLogStore` with `createOtpkitLogTables`, and `runLogStoreContract`. `@otpkitjs/server` gains `adminKeys` and a `/admin` dashboard to search requests and reveal a recipient.

## 0.1.1

### Patch Changes

- 79803e5: Add npm keywords so the packages show up in npm search for otpkit and OTP terms.
