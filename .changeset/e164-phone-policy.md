---
"@otpkitjs/core": patch
---

Add `policy.phone` (`{ countryCode, nationalLength }`) to normalize phone recipients to E.164 before hashing, rate limits, the request log and sending. Without it, `9000000001` and `+919000000001` count as different recipients, so changing the format got around the per-recipient rate limit. Off by default. Also exports `normalizePhone`.
