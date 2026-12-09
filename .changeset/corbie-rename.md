---
"@corbie-js/mail": major
---

Rename the package to `@corbie-js/mail` and align the SDK with Corbie.

- Signed endpoint requests use the `X-Corbie-*` headers.
- Examples and defaults use `smtp.corbie.mx`, `https://api.corbie.sh`, and
  `wss://nats.corbie.sh`.
- Routing-script references use the `corbie.*` namespace.
- The MIME boundary and NATS client name use Corbie branding.
