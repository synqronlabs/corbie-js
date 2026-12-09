---
"@corbie-js/mail": minor
---

Add a browser-safe `@corbie-js/mail/address` entry for RFC 5322 mailbox
parsing. The address path now uses `TextEncoder` for octet limits and the
platform Base64 globals for encoded words, so it no longer imports
`node:buffer`.
