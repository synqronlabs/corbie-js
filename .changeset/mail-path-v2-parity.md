---
"@corbie-js/mail": minor
---

Align the mail path SDK with the Corbie v0.4 contract.

- Add HTTPS raw-message submission through `Client` with a `baseUrl` option and
  the explicit `HttpClient`, including `HTTPError` (`SubmissionError`) with
  status, stable problem code, detail, `Retry-After` parsed into milliseconds,
  and wrapped `SMTPError` mappings.
- Add notification webhook delivery support: `webhookHeaders.event`,
  `Verifier.verifyEvent`, `Verifier.verifyNotification`, and `decodeEvent` in
  both `@corbie-js/mail/webhook` and `@corbie-js/mail/notify`.
- Document Corbie's pull notification stream alongside signed notification
  webhook subscriptions.
