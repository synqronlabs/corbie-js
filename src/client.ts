import type { ConnectionOptions as TlsConnectionOptions } from "node:tls";

import { parseAddress } from "./address.js";
import { DeliveryByUnsupportedError, SMTPTransactionError } from "./errors.js";
import {
  DEFAULT_HTTP_SUBMISSION_TIMEOUT,
  HttpTransport,
  resolveHttpSubmissionEndpoint,
} from "./internal/http.js";
import { SmtpDialer } from "./internal/smtp/dialer.js";
import {
  SmtpSessionError as InternalSessionError,
  SmtpTransactionError as InternalTransactionError,
  smtpSessionErrorKind,
} from "./internal/smtp/errors.js";
import { SmtpPool } from "./internal/smtp/pool.js";
import type {
  SmtpEnvelope,
  SmtpRecipient,
  TransactionResult,
} from "./internal/smtp/transaction.js";
import {
  Message,
  type BuiltMessage,
  type DeliveryBy,
  type DsnReturn,
  type Envelope,
  type EnvelopeRecipient,
} from "./message.js";
import { parseMessageRef, type Result } from "./result.js";

/** The default Corbie SMTP submission port. */
export const defaultAddressPort = 587;

/** Options for a {@link Client}. */
export interface ClientOptions {
  /** The submission server host. A port must not be included. */
  readonly host: string;
  /** The submission server port. Defaults to {@link defaultAddressPort}. */
  readonly port?: number;
  /** The submission API key username, for example `crb_tx_ab12cd34ef56`. */
  readonly username: string;
  /** The submission API key secret. */
  readonly secret: string;
  /** STARTTLS options, for example a custom CA or `servername`. */
  readonly tls?: TlsConnectionOptions;
  /** The maximum number of pooled connections. Defaults to 5. */
  readonly poolSize?: number;
  /** The TCP connect deadline in milliseconds. Defaults to 30000. */
  readonly connectTimeout?: number;
  /** The per-read deadline in milliseconds. Defaults to 300000. */
  readonly readTimeout?: number;
  /** The per-write deadline in milliseconds. Defaults to 300000. */
  readonly writeTimeout?: number;
  /** The name sent in EHLO. Defaults to `localhost`. */
  readonly localName?: string;
}

/** A minimal `fetch`-compatible function. @public */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Options for submitting over the Corbie HTTPS submission endpoint.
 *
 * Use with {@link Client} or {@link HttpClient}. The endpoint defaults to
 * `POST <baseUrl>/v1/messages`.
 *
 * @public
 */
export interface HttpClientOptions {
  /** The HTTPS submission base URL, for example `https://smtp.corbie.mx`. */
  readonly baseUrl: string;
  /** The submission credential username, for example `crb_tx_ab12cd34ef56`. */
  readonly username: string;
  /** The submission credential secret. */
  readonly secret: string;
  /** The `fetch` implementation to use. Defaults to the global `fetch`. */
  readonly fetch?: FetchLike;
  /** The whole-request timeout in milliseconds. Defaults to 660000 (11 minutes). */
  readonly timeout?: number;
}

/**
 * Options for {@link HttpClient} when deriving the HTTPS base URL from a host
 * and optional port.
 *
 * @public
 */
export interface HttpClientAddressOptions {
  /** The submission server host. A scheme or port must not be included. */
  readonly host: string;
  /** The HTTPS port. Defaults to 443. */
  readonly port?: number;
  /** The submission credential username, for example `crb_tx_ab12cd34ef56`. */
  readonly username: string;
  /** The submission credential secret. */
  readonly secret: string;
  /** The `fetch` implementation to use. Defaults to the global `fetch`. */
  readonly fetch?: FetchLike;
  /** The whole-request timeout in milliseconds. Defaults to 660000 (11 minutes). */
  readonly timeout?: number;
}

/**
 * Per-call options for {@link Client.send} and {@link Client.sendRaw}.
 *
 * The envelope extension fields are SMTP-only; the HTTPS transport rejects them
 * rather than silently dropping them.
 */
export interface SendOptions {
  /** Cancels the submission. */
  readonly signal?: AbortSignal;
  /**
   * Requests an RFC 2852 `DELIVERBY` deadline. The server must advertise
   * `DELIVERBY`, and for mode `R` the interval must meet its advertised
   * minimum.
   */
  readonly deliveryBy?: DeliveryBy;
  /** Requests the RFC 3461 `RET` DSN return type. The server must advertise DSN. */
  readonly dsnRet?: DsnReturn;
  /** Sets the RFC 3461 `ENVID` envelope identifier. The server must advertise DSN. */
  readonly envid?: string;
  /**
   * Requests the RFC 8689 `REQUIRETLS` parameter, requiring TLS on every
   * delivery hop. The submission server must advertise `REQUIRETLS` or the
   * send fails with an {@link SMTPError}.
   */
  readonly requireTls?: boolean;
  /**
   * Additional `MAIL FROM` parameters. Names are upper-cased and used verbatim;
   * a parameter without a value is emitted as a bare keyword. A `BY` entry is
   * ignored when {@link SendOptions.deliveryBy} is set.
   */
  readonly extensionParams?: ReadonlyMap<string, string>;
}

const DEFAULT_POOL_SIZE = 5;

/**
 * Submits mail to Corbie over SMTP or the HTTPS submission endpoint.
 *
 * With {@link ClientOptions.host} a client maintains a bounded pool of
 * authenticated SMTP connections and is safe for concurrent use. Submission
 * requires STARTTLS and SMTP AUTH, so both are always used. With
 * {@link HttpClientOptions.baseUrl} (or the explicit {@link HttpClient}) it
 * submits raw RFC 5322 messages to `POST /v1/messages` using the same listener
 * credential over HTTP Basic auth.
 *
 * @example
 * ```ts
 * const secret = process.env.CORBIE_SECRET;
 * if (secret === undefined || secret === "") {
 *   throw new Error("CORBIE_SECRET is required");
 * }
 *
 * const client = new Client({
 *   host: "smtp.corbie.mx",
 *   username: "crb_tx_ab12cd34ef56",
 *   secret,
 * });
 * const result = await client.send(
 *   new Message().from("noreply@acme.example").to("customer@example.com").text("Hi"),
 * );
 * await client.close();
 * ```
 *
 * @public
 */
export class Client {
  private readonly pool: SmtpPool | undefined;
  private readonly http: HttpTransport | undefined;

  /**
   * @param options - The server address or base URL, credentials, and tuning
   * options.
   * @throws `Error` When required options are missing or invalid.
   */
  constructor(options: ClientOptions | HttpClientOptions) {
    if (options === null || typeof options !== "object") {
      throw new Error("mail: options are required");
    }
    if (isHttpClientOptions(options)) {
      if ("host" in options && options.host !== undefined) {
        throw new Error("mail: use either host or baseUrl, not both");
      }
      if (options.username.trim() === "") {
        throw new Error("mail: username must not be empty");
      }
      if (options.secret === "") {
        throw new Error("mail: secret must not be empty");
      }
      const timeout = options.timeout ?? DEFAULT_HTTP_SUBMISSION_TIMEOUT;
      if (!Number.isFinite(timeout) || timeout <= 0) {
        throw new Error(`mail: invalid timeout ${timeout}`);
      }
      const fetchImpl = options.fetch === undefined ? globalThis.fetch : options.fetch;
      if (typeof fetchImpl !== "function") {
        throw new Error("mail: fetch must be a function");
      }
      this.http = new HttpTransport({
        endpoint: resolveHttpSubmissionEndpoint(options.baseUrl),
        username: options.username,
        secret: options.secret,
        fetch: fetchImpl,
        timeout,
      });
      this.pool = undefined;
      return;
    }

    const port = options.port ?? defaultAddressPort;
    if (!("host" in options) || typeof options.host !== "string" || options.host.trim() === "") {
      throw new Error("mail: server host is required");
    }
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`mail: invalid server port ${port}`);
    }
    if (options.username.trim() === "") {
      throw new Error("mail: username must not be empty");
    }
    if (options.secret === "") {
      throw new Error("mail: secret must not be empty");
    }
    if (
      options.poolSize !== undefined &&
      (!Number.isInteger(options.poolSize) || options.poolSize <= 0)
    ) {
      throw new Error(`mail: invalid pool size ${options.poolSize}`);
    }

    const dialer = new SmtpDialer({
      host: options.host,
      port,
      localName: options.localName,
      connectTimeout: options.connectTimeout,
      readTimeout: options.readTimeout,
      writeTimeout: options.writeTimeout,
      tls: options.tls,
      auth: { username: options.username, password: options.secret },
      startTls: true,
      requireTls: true,
    });
    this.pool = new SmtpPool({
      dialer,
      size: options.poolSize ?? DEFAULT_POOL_SIZE,
    });
    this.http = undefined;
  }

  /**
   * Sends a composed message.
   *
   * @param message - The message to submit. It may be sent more than once.
   * @param options - An optional cancellation signal.
   * @returns The server's result for the submission.
   * @throws {@link SMTPError} When the SMTP server rejects a command.
   * @throws {@link SMTPTransactionError} When every recipient is rejected; the
   * per-recipient detail is on {@link SMTPTransactionError.result}.
   * @throws {@link HTTPError} When the HTTPS submission endpoint refuses the
   * request.
   *
   * @public
   */
  async send(message: Message, options: SendOptions = {}): Promise<Result> {
    if (!(message instanceof Message)) {
      throw new Error("mail: message is required");
    }
    if (this.http !== undefined) {
      return this.http.send(message, options);
    }
    const built = await message.resolve();
    const pool = this.requirePool();
    return this.transact(
      (signal) => pool.send(this.toEnvelope(built, options), built.data, {}, signal),
      options.signal,
    );
  }

  /**
   * Streams an already serialized RFC 5322 message with an explicit envelope.
   *
   * The message is not parsed, so the caller is responsible for RFC 5322
   * correctness. Prefer this for large or pre-rendered messages.
   *
   * @param envelope - The SMTP envelope, independent of the message headers.
   * @param data - The raw message bytes, or an async stream of chunks.
   * @param options - An optional cancellation signal.
   * @returns The server's result for the submission.
   * @throws {@link SMTPError} When the SMTP server rejects a command.
   * @throws {@link SMTPTransactionError} When every recipient is rejected.
   * @throws {@link HTTPError} When the HTTPS submission endpoint refuses the
   * request.
   *
   * @public
   */
  async sendRaw(
    envelope: Envelope,
    data: Uint8Array | AsyncIterable<Uint8Array>,
    options: SendOptions = {},
  ): Promise<Result> {
    const smtpEnvelope = this.envelopeFromPublic(envelope, options);
    if (this.http !== undefined) {
      return this.http.sendRaw(smtpEnvelope, data, options);
    }
    const pool = this.requirePool();
    return this.transact((signal) => pool.sendRaw(smtpEnvelope, data, {}, signal), options.signal);
  }

  /**
   * Releases the pooled connections. It is safe to call more than once.
   *
   * For the HTTPS transport there are no pooled connections to release.
   */
  async close(): Promise<void> {
    if (this.http !== undefined) {
      return;
    }
    await this.requirePool().close();
  }

  /** Returns the SMTP pool, reporting an uninitialized client cleanly. */
  private requirePool(): SmtpPool {
    if (this.pool === undefined) {
      throw new Error("mail: client is not initialized");
    }
    return this.pool;
  }

  private async transact(
    run: (signal?: AbortSignal) => Promise<TransactionResult>,
    signal?: AbortSignal,
  ): Promise<Result> {
    try {
      return toResult(await run(signal));
    } catch (error) {
      throw translateError(error);
    }
  }

  private toEnvelope(built: BuiltMessage, options: SendOptions): SmtpEnvelope {
    return {
      from: built.from,
      recipients: built.recipients.map((address) => ({ address })),
      size: built.size,
      smtpUtf8: built.smtpUtf8,
      bodyType: built.eightBitMime ? "8BITMIME" : undefined,
      deliveryBy: options.deliveryBy,
      requireTls: options.requireTls,
      dsnRet: options.dsnRet,
      envid: options.envid,
      extensionParams: options.extensionParams,
    };
  }

  private envelopeFromPublic(envelope: Envelope, options: SendOptions): SmtpEnvelope {
    const from =
      envelope.from === undefined || envelope.from.trim() === ""
        ? undefined
        : parseAddress(envelope.from);
    return {
      from,
      recipients: envelope.to.map(toSmtpRecipient),
      deliveryBy: options.deliveryBy,
      requireTls: options.requireTls,
      dsnRet: options.dsnRet,
      envid: options.envid,
      extensionParams: options.extensionParams,
    };
  }
}

/** Narrows constructor options to the HTTPS form. */
function isHttpClientOptions(
  options: ClientOptions | HttpClientOptions,
): options is HttpClientOptions {
  return "baseUrl" in options;
}

/** Converts a public envelope recipient into its internal form. */
function toSmtpRecipient(recipient: string | EnvelopeRecipient): SmtpRecipient {
  if (typeof recipient === "string") {
    return { address: parseAddress(recipient) };
  }
  return {
    address: parseAddress(recipient.address),
    dsnNotify: recipient.notify === undefined ? undefined : [...recipient.notify],
    dsnOrcpt: recipient.orcpt === undefined ? undefined : normalizeOrcpt(recipient.orcpt),
  };
}

/** Defaults a bare `ORCPT` value to the `rfc822` address type. */
function normalizeOrcpt(value: string): string {
  const trimmed = value.trim();
  return trimmed.includes(";") ? trimmed : `rfc822;${trimmed}`;
}

/** Converts an internal transaction result into the public result. */
function toResult(transaction: TransactionResult): Result {
  const response = transaction.response;
  return {
    messageRef: response === undefined ? "" : parseMessageRef(response.message),
    code: response?.code ?? 0,
    message: response?.message ?? "",
    recipients: transaction.recipients.map((recipient) => ({
      address: recipient.address,
      accepted: recipient.accepted,
      error: recipient.error,
    })),
  };
}

/** Maps internal failures onto the public error surface. */
function translateError(error: unknown): Error {
  if (error instanceof InternalTransactionError) {
    return new SMTPTransactionError(error.message, toResult(error.result));
  }
  if (
    error instanceof InternalSessionError &&
    error.kind === smtpSessionErrorKind.deliveryByNotSupported
  ) {
    return new DeliveryByUnsupportedError();
  }
  if (error instanceof Error) {
    return error;
  }
  return new Error(String(error));
}
