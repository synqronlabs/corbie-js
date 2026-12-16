import type { Result } from "./result.js";

/**
 * The reason a mailbox address was rejected.
 *
 * Each value corresponds to a distinct, programmatically recognizable failure,
 * so callers can decide whether to retry, ask the user to fix the address, or
 * drop it.
 *
 * @public
 */
export const addressErrorKind = {
  /** The input is not a single valid mailbox address. */
  invalidAddress: "invalid-address",
  /** The address has no `@` separating the local part from the domain. */
  missingAt: "missing-at",
  /** The local part is empty, as in `@example.com`. */
  localPartEmpty: "local-part-empty",
  /** The local part is not valid dot-atom or quoted-string syntax. */
  invalidLocalPart: "invalid-local-part",
  /** The domain is empty, as in `user@`. */
  domainEmpty: "domain-empty",
  /** The domain is not a valid DNS name or internationalized domain. */
  invalidDomain: "invalid-domain",
  /** The domain literal is not a valid IP address or general address literal. */
  invalidDomainLiteral: "invalid-domain-literal",
  /** The local part exceeds the 64-octet limit from RFC 5321. */
  localPartTooLong: "local-part-too-long",
  /** The domain exceeds the 255-octet limit from RFC 5321. */
  domainTooLong: "domain-too-long",
  /** The complete address exceeds the 254-octet limit from RFC 5321. */
  addressTooLong: "address-too-long",
  /** The input contains an unpaired surrogate and is not valid UTF-8. */
  invalidUtf8: "invalid-utf8",
  /** The input contains a bare line break or a fold without trailing whitespace. */
  invalidLineEnding: "invalid-line-ending",
  /** A quoted string, comment, or display name contains a control character. */
  invalidHeaderValue: "invalid-header-value",
  /** A display name uses an RFC 2047 character set that cannot be decoded. */
  unsupportedCharset: "unsupported-charset",
} as const;

/** The reason a mailbox address was rejected. */
export type AddressErrorKind = (typeof addressErrorKind)[keyof typeof addressErrorKind];

/**
 * A mailbox address that could not be parsed.
 *
 * Instances carry a stable {@link AddressError.kind} so callers can branch on
 * the failure without matching message text. Errors raised while validating a
 * {@link Message} are collected in an `AggregateError` and keep their kind.
 *
 * @example
 * ```ts
 * try {
 *   await client.send(new Message().from("noreply@acme.example").to(input));
 * } catch (error) {
 *   if (error instanceof AggregateError) {
 *     for (const problem of error.errors) {
 *       if (problem instanceof AddressError && problem.kind === addressErrorKind.invalidDomain) {
 *         // The domain is not resolvable as a DNS name.
 *       }
 *     }
 *   }
 * }
 * ```
 *
 * @public
 */
export class AddressError extends Error {
  /** The classified reason the address was rejected. */
  readonly kind: AddressErrorKind;

  /**
   * @param options - The failure kind, a human-readable description, and the
   * underlying error when this error wraps one.
   */
  constructor(options: { kind: AddressErrorKind; message: string; cause?: unknown }) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AddressError";
    this.kind = options.kind;
  }
}

/**
 * An SMTP reply that rejected a submission.
 *
 * It is thrown when the server refuses a command, for example when the sender
 * domain is not authorized or a recipient is rejected. Inspect {@link SMTPError.code}
 * or {@link SMTPError.enhancedCode} to make a delivery decision; the `message`
 * is intended for humans and is not stable.
 *
 * @public
 */
export class SMTPError extends Error {
  /** The three-digit SMTP reply code. */
  readonly code: number;

  /** The RFC 3463 enhanced status code, when the server supplied one. */
  readonly enhancedCode?: string;

  /** @param options - The reply code, optional enhanced code, and reply text. */
  constructor(options: { code: number; enhancedCode?: string; message: string }) {
    super(options.message);
    this.name = "SMTPError";
    this.code = options.code;
    this.enhancedCode = options.enhancedCode;
  }

  /** Reports whether the failure is permanent (5xx). Retrying is unlikely to succeed. */
  get permanent(): boolean {
    return this.code >= 500 && this.code < 600;
  }

  /** Reports whether the failure is transient (4xx). The message may be retried later. */
  get transient(): boolean {
    return this.code >= 400 && this.code < 500;
  }
}

/**
 * Options for an {@link HTTPError}.
 *
 * @public
 */
export interface HTTPErrorOptions {
  /** The HTTP response status. */
  readonly statusCode: number;
  /** The stable machine-readable problem code, when provided. */
  readonly code?: string;
  /** The human-readable explanation, when provided. */
  readonly detail?: string;
  /** The server-requested retry delay in milliseconds, when present. */
  readonly retryAfter?: number;
  /** The underlying SMTP refusal, when the mail server made the decision. */
  readonly smtp?: SMTPError;
}

/**
 * A refusal from the Corbie HTTPS submission endpoint.
 *
 * {@link HTTPError.statusCode} is the HTTP status, {@link HTTPError.code} is
 * the stable problem code from the response body (for example
 * `not_permitted`, `rate_limited`, or `message_too_large`), and
 * {@link HTTPError.detail} is a human-readable explanation that is not stable.
 * When the endpoint's mail server made the decision, {@link HTTPError.smtp}
 * carries its reply and is also the error's `cause`.
 *
 * @example
 * ```ts
 * try {
 *   await client.send(message);
 * } catch (error) {
 *   if (error instanceof HTTPError && error.retryable) {
 *     // Retry after error.retryAfter ?? a backoff with a stable Message-ID.
 *   }
 * }
 * ```
 *
 * @public
 */
export class HTTPError extends Error {
  /** The HTTP response status. */
  readonly statusCode: number;

  /** The stable machine-readable problem code, or an empty string. */
  readonly code: string;

  /** The safe human-readable explanation, or an empty string. */
  readonly detail: string;

  /** The server-requested retry delay in milliseconds, when present. */
  readonly retryAfter?: number;

  /** The underlying SMTP refusal, when the mail server made the decision. */
  readonly smtp?: SMTPError;

  /**
   * @param options - The HTTP status, problem details, retry hint, and
   * underlying SMTP refusal.
   */
  constructor(options: HTTPErrorOptions) {
    const parts = ["mail: HTTP submission"];
    if (options.statusCode !== 0) {
      parts.push(String(options.statusCode));
    }
    if (options.code !== undefined && options.code !== "") {
      parts.push(options.code);
    }
    let message = parts.join(" ");
    const detail = options.detail ?? "";
    if (detail !== "") {
      message += `: ${detail}`;
    } else if (options.smtp !== undefined && options.smtp.message !== "") {
      message += `: ${options.smtp.message}`;
    }
    super(message, options.smtp === undefined ? undefined : { cause: options.smtp });
    this.name = "HTTPError";
    this.statusCode = options.statusCode;
    this.code = options.code ?? "";
    this.detail = options.detail ?? "";
    this.retryAfter = options.retryAfter;
    this.smtp = options.smtp;
  }

  /**
   * Reports whether the request may succeed if retried later.
   *
   * Rate limits (429) and server-side failures (5xx) are retryable.
   */
  get retryable(): boolean {
    return this.statusCode === 429 || this.statusCode >= 500;
  }

  /**
   * Reports whether the refusal is permanent.
   *
   * When {@link HTTPError.smtp} is present the server's SMTP classification is
   * used; otherwise permanent refusals are 4xx responses other than 429.
   */
  get permanent(): boolean {
    if (this.smtp !== undefined) {
      return this.smtp.permanent;
    }
    return this.statusCode >= 400 && this.statusCode < 500 && this.statusCode !== 429;
  }
}

/** An alias for {@link HTTPError}. @public */
export { HTTPError as SubmissionError };

/**
 * The submission server did not advertise the `DELIVERBY` extension, so a
 * requested delivery deadline (RFC 2852) cannot be honored.
 *
 * This is a local capability failure, not an SMTP reply; it is thrown before
 * the transaction starts.
 *
 * @public
 */
export class DeliveryByUnsupportedError extends Error {
  constructor() {
    super("mail: server does not support DELIVERBY");
    this.name = "DeliveryByUnsupportedError";
  }
}

/**
 * A submission the server rejected after per-recipient results were collected.
 *
 * It is thrown when every envelope recipient was rejected. The per-recipient
 * detail remains available in {@link SMTPTransactionError.result}.
 *
 * @public
 */
export class SMTPTransactionError extends Error {
  /** The per-recipient results collected before the failure. */
  readonly result: Result;

  /**
   * @param message - A human-readable description.
   * @param result - The partial submission result.
   */
  constructor(message: string, result: Result) {
    super(message);
    this.name = "SMTPTransactionError";
    this.result = result;
  }
}
