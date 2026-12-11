# @otpkitjs/server

## 0.2.1

### Patch Changes

- Updated dependencies [5f3cf65]
  - @otpkitjs/core@0.2.1
  - @otpkitjs/metrics-prometheus@0.2.1

## 0.2.0

### Minor Changes

- c6acb8c: Add an optional request log: `requestLog` config with `listRequests`, `revealRecipient` (reason required, audited) and `purgeRequestLog` (90-day default retention). Recipients are stored masked, with optional encryption and a blind index. Add `memoryLogStore`, `sequelizeLogStore` with `createOtpkitLogTables`, and `runLogStoreContract`. `@otpkitjs/server` gains `adminKeys` and a `/admin` dashboard to search requests and reveal a recipient.
- 7a36570: Add the TRAI draft OTP SMS format: `brand`, `purposeLabels` and `trai` policy options, `TRAI_TEMPLATES`, `checkTraiTemplate`, and an optional `reference` on send and resend (also in the server API). Add `createFieldCipher` for AES-256-GCM encryption of stored personal data with key rotation and an HMAC blind index.

### Patch Changes

- Updated dependencies [c6acb8c]
- Updated dependencies [7a36570]
  - @otpkitjs/core@0.2.0
  - @otpkitjs/metrics-prometheus@0.2.0

## 0.1.1

### Patch Changes

- Updated dependencies [79803e5]
  - @otpkitjs/core@0.1.1
  - @otpkitjs/metrics-prometheus@0.1.1
