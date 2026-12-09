/**
 * Browser-safe RFC 5322 mailbox parsing.
 *
 * This entry point exposes address parsing without the SMTP client, NATS
 * notifications, or any Node.js built-in, so it can run in browsers, workers,
 * and edge runtimes. Import it as `@corbie-js/mail/address`.
 *
 * @packageDocumentation
 */

export { parseAddress, parseAddressList } from "../address.js";
export type { MailboxAddress } from "../address.js";
export { AddressError, addressErrorKind } from "../errors.js";
export type { AddressErrorKind } from "../errors.js";
