# @otpkitjs/core

## 0.2.1

### Patch Changes

- 5f3cf65: Add `policy.phone` (`{ countryCode, nationalLength }`) to normalize phone recipients to E.164 before hashing, rate limits, the request log and sending. Without it, `9000000001` and `+919000000001` count as different recipients, so changing the format got around the per-recipient rate limit. Off by default. Also exports `normalizePhone`.

## 0.2.0

### Minor Changes

- c6acb8c: Add an optional request log: `requestLog` config with `listRequests`, `revealRecipient` (reason required, audited) and `purgeRequestLog` (90-day default retention). Recipients are stored masked, with optional encryption and a blind index. Add `memoryLogStore`, `sequelizeLogStore` with `createOtpkitLogTables`, and `runLogStoreContract`. `@otpkitjs/server` gains `adminKeys` and a `/admin` dashboard to search requests and reveal a recipient.
- 7a36570: Add the TRAI draft OTP SMS format: `brand`, `purposeLabels` and `trai` policy options, `TRAI_TEMPLATES`, `checkTraiTemplate`, and an optional `reference` on send and resend (also in the server API). Add `createFieldCipher` for AES-256-GCM encryption of stored personal data with key rotation and an HMAC blind index.

## 0.1.1

### Patch Changes

- 79803e5: Add npm keywords so the packages show up in npm search for otpkit and OTP terms.
