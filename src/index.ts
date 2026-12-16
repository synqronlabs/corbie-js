/**
 * TypeScript SDK for the Corbie mail-facing runtime surfaces.
 *
 * The package submits email through the Corbie SMTP or HTTPS submission
 * endpoint and provides runtime helpers for signed endpoint-call and
 * notification webhook verification, client notifications, inbound message
 * parsing, and recipient feedback. It mirrors the Go SDK at
 * {@link https://github.com/synqronlabs/corbie-go/tree/main/mail}.
 *
 * @packageDocumentation
 */

export { parseAddress, parseAddressList } from "./address.js";
export type { MailboxAddress } from "./address.js";
export { Client, defaultAddressPort } from "./client.js";
export type {
  ClientOptions,
  FetchLike,
  HttpClientAddressOptions,
  HttpClientOptions,
  SendOptions,
} from "./client.js";
export {
  AddressError,
  addressErrorKind,
  DeliveryByUnsupportedError,
  HTTPError,
  SMTPError,
  SMTPTransactionError,
  SubmissionError,
} from "./errors.js";
export type { AddressErrorKind, HTTPErrorOptions } from "./errors.js";
export { HttpClient } from "./http.js";
export { Message } from "./message.js";
export type {
  Attachment,
  DeliveryBy,
  DsnNotify,
  DsnReturn,
  Envelope,
  EnvelopeRecipient,
  Header,
  MediaType,
} from "./message.js";
export type { RecipientResult, Result } from "./result.js";
export type { RenderedTemplate, TemplateRenderer } from "./template.js";
