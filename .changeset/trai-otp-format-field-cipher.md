---
"@otpkitjs/core": minor
"@otpkitjs/server": minor
---

Add the TRAI draft OTP SMS format: `brand`, `purposeLabels` and `trai` policy options, `TRAI_TEMPLATES`, `checkTraiTemplate`, and an optional `reference` on send and resend (also in the server API). Add `createFieldCipher` for AES-256-GCM encryption of stored personal data with key rotation and an HMAC blind index.
