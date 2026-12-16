/**
 * HTTPS raw-message submission transport.
 *
 * A submission is one `POST /v1/messages` request with the envelope in the
 * query string, HTTP Basic authentication using the listener credential, and
 * the RFC 5322 message as `message/rfc822`.
 *
 * @internal
 */

import { Buffer } from "node:buffer";
import { STATUS_CODES } from "node:http";

import { mailboxToString, type MailboxAddress } from "../address.js";
import type { SendOptions } from "../client.js";
import { HTTPError, SMTPError } from "../errors.js";
import type { Message } from "../message.js";
import type { Result } from "../result.js";
import { readBoundedBody } from "./body.js";
import type { SmtpEnvelope } from "./smtp/transaction.js";

/** The HTTPS submission endpoint path. @internal */
export const httpSubmissionPath = "/v1/messages";

/** Default whole-request timeout for one HTTPS submission. @internal */
export const DEFAULT_HTTP_SUBMISSION_TIMEOUT = 11 * 60 * 1000;

/** Maximum response body accepted from the HTTPS submission endpoint. @internal */
const MAX_HTTP_RESPONSE_BODY = 1 << 20;

/** Options for an {@link HttpTransport}. @internal */
export interface HttpTransportOptions {
  /** The resolved `/v1/messages` endpoint URL. */
  readonly endpoint: string;
  /** The listener credential username. */
  readonly username: string;
  /** The listener credential secret. */
  readonly secret: string;
  /** The fetch implementation used for requests. */
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** The whole-request timeout in milliseconds. */
  readonly timeout: number;
}

/** A `RequestInit` that can carry the Node.js streaming-body flag. @internal */
interface StreamingRequestInit extends RequestInit {
  readonly duplex?: "half";
}

/** Reports that an HTTPS submission response exceeded the response bound. @internal */
class HttpResponseLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HttpResponseLimitError";
  }
}

/**
 * Resolves a base URL to the HTTPS submission endpoint URL.
 *
 * A trailing slash is removed. When the path does not already end in
 * `/v1/messages`, that path is appended.
 *
 * @param baseUrl - The configured HTTP submission base URL.
 * @returns The endpoint URL, preserving any base path and query.
 *
 * @internal
 */
export function resolveHttpSubmissionEndpoint(baseUrl: string): string {
  const value = baseUrl.trim();
  if (value === "") {
    throw new Error("mail: base URL must not be empty");
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (cause) {
    throw new Error("mail: parse HTTP submission base URL", { cause });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(
      `mail: HTTP submission base URL must use http or https, got ${JSON.stringify(
        parsed.protocol.replace(/:$/, ""),
      )}`,
    );
  }
  if (parsed.host === "") {
    throw new Error("mail: HTTP submission base URL must include a host");
  }
  const trimmedPath = parsed.pathname.replace(/\/+$/, "");
  if (!trimmedPath.endsWith(httpSubmissionPath)) {
    parsed.pathname = `${trimmedPath}${httpSubmissionPath}`;
  } else {
    parsed.pathname = trimmedPath;
  }
  parsed.hash = "";
  return parsed.toString();
}

/**
 * Builds the HTTP submission URL for an envelope, preserving base query
 * parameters.
 *
 * @param endpoint - The resolved `/v1/messages` endpoint.
 * @param from - The envelope sender, or `undefined` for a null reverse-path.
 * @param recipients - The envelope recipients.
 * @returns The request URL with `from` and repeated `to` query parameters.
 *
 * @internal
 */
export function httpSubmissionUrl(
  endpoint: string,
  from: MailboxAddress | undefined,
  recipients: readonly MailboxAddress[],
): string {
  const target = new URL(endpoint);
  target.searchParams.set("from", from === undefined ? "" : mailboxToString(from));
  for (const recipient of recipients) {
    target.searchParams.append("to", mailboxToString(recipient));
  }
  target.hash = "";
  return target.toString();
}

/**
 * Submits raw RFC 5322 messages over the Corbie HTTPS endpoint.
 *
 * @internal
 */
export class HttpTransport {
  private readonly endpoint: string;
  private readonly username: string;
  private readonly secret: string;
  private readonly fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
  private readonly timeout: number;

  constructor(options: HttpTransportOptions) {
    this.endpoint = options.endpoint;
    this.username = options.username;
    this.secret = options.secret;
    this.fetchImpl = options.fetch;
    this.timeout = options.timeout;
  }

  /**
   * Serializes a composed message and submits it over HTTPS.
   *
   * @param message - The message to serialize and submit.
   * @param options - Per-call send options and cancellation signal.
   * @returns The accepted result.
   */
  async send(message: Message, options: SendOptions): Promise<Result> {
    const built = await message.resolve();
    rejectUnsupportedSendOptions(options);
    return this.submit(built.from, built.recipients, built.data, options.signal);
  }

  /**
   * Submits a pre-serialized raw message over HTTPS.
   *
   * @param envelope - The validated envelope.
   * @param data - The raw message bytes or async chunk stream.
   * @param options - Per-call send options and cancellation signal.
   * @returns The accepted result.
   */
  async sendRaw(
    envelope: SmtpEnvelope,
    data: Uint8Array | AsyncIterable<Uint8Array>,
    options: SendOptions,
  ): Promise<Result> {
    rejectUnsupportedSendOptions(options);
    rejectUnsupportedEnvelope(envelope);
    if (data === undefined || data === null) {
      throw new Error("mail: message data is required");
    }
    return this.submit(
      envelope.from,
      envelope.recipients.map((recipient) => recipient.address),
      data,
      options.signal,
    );
  }

  /** Sends one HTTPS submission and maps its response. */
  private async submit(
    from: MailboxAddress | undefined,
    recipients: readonly MailboxAddress[],
    data: Uint8Array | AsyncIterable<Uint8Array>,
    signal: AbortSignal | undefined,
  ): Promise<Result> {
    if (recipients.length === 0) {
      throw new Error("mail: envelope requires at least one recipient");
    }

    const target = httpSubmissionUrl(this.endpoint, from, recipients);
    const controller = new AbortController();
    const onAbort = (): void => {
      controller.abort(signal?.reason);
    };
    if (signal?.aborted === true) {
      controller.abort(signal.reason);
    } else {
      signal?.addEventListener("abort", onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      controller.abort(new Error(`mail: HTTP submission timed out after ${this.timeout} ms`));
    }, this.timeout);
    timer.unref();

    try {
      const isStream = !(data instanceof Uint8Array);
      const body: RequestInit["body"] = isStream ? streamFromAsyncIterable(data) : data;
      let init: StreamingRequestInit = {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Basic ${Buffer.from(`${this.username}:${this.secret}`, "utf8").toString("base64")}`,
          "Content-Type": "message/rfc822",
        },
        body,
        signal: controller.signal,
      };
      if (isStream) {
        init = { ...init, duplex: "half" };
      }

      let response: Response;
      try {
        response = await this.fetchImpl(target, init);
      } catch (cause) {
        throw new Error("mail: submit over HTTPS", { cause });
      }

      let raw: Uint8Array;
      try {
        raw = await readBoundedBody({
          stream: response.body,
          limit: MAX_HTTP_RESPONSE_BODY,
          signal: controller.signal,
          label: "mail: HTTP submission response",
          tooLarge: (message) => new HttpResponseLimitError(message),
        });
      } catch (error) {
        if (error instanceof HttpResponseLimitError) {
          throw error;
        }
        throw new Error("mail: read HTTP submission response", { cause: error });
      }

      if (response.status === 202) {
        return {
          messageRef: parseAcceptedMessageRef(raw),
          code: response.status,
          message: responseStatusLine(response),
          recipients: [],
        };
      }
      throw buildHttpError(response, raw, Date.now());
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

/** Rejects SMTP-only send options on the HTTPS transport. */
function rejectUnsupportedSendOptions(options: SendOptions): void {
  if (
    options.deliveryBy !== undefined ||
    options.requireTls === true ||
    options.dsnRet !== undefined ||
    options.envid !== undefined ||
    (options.extensionParams !== undefined && options.extensionParams.size > 0)
  ) {
    throw new Error(
      "mail: HTTP submission does not support DELIVERBY, REQUIRETLS, or DSN envelope parameters",
    );
  }
}

/** Rejects SMTP-only envelope parameters before an HTTPS request is made. */
function rejectUnsupportedEnvelope(envelope: SmtpEnvelope): void {
  if (
    envelope.deliveryBy !== undefined ||
    envelope.requireTls === true ||
    envelope.dsnRet !== undefined ||
    envelope.envid !== undefined ||
    (envelope.extensionParams !== undefined && envelope.extensionParams.size > 0) ||
    envelope.recipients.some(
      (recipient) => recipient.dsnNotify !== undefined || recipient.dsnOrcpt !== undefined,
    )
  ) {
    throw new Error(
      "mail: HTTP submission does not support DELIVERBY, REQUIRETLS, or DSN envelope parameters",
    );
  }
}

/** Converts async chunks into a fetch-compatible byte stream. */
function streamFromAsyncIterable(source: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done === true) {
          controller.close();
          return;
        }
        if (!(next.value instanceof Uint8Array)) {
          throw new TypeError("mail: message chunk must be a Uint8Array");
        }
        controller.enqueue(next.value);
      } catch (error) {
        controller.error(error);
        try {
          await iterator.return?.();
        } catch {
          // The stream is already failed; a cleanup failure does not change it.
        }
      }
    },
    async cancel() {
      try {
        await iterator.return?.();
      } catch {
        // Cancellation is already complete.
      }
    },
  });
}

/** Parses the optional `message_ref` from a 202 response body. */
function parseAcceptedMessageRef(raw: Uint8Array): string {
  const text = new TextDecoder().decode(raw).trim();
  if (text === "") {
    return "";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new Error("mail: decode HTTP submission response", { cause });
  }
  if (parsed === null) {
    return "";
  }
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("mail: decode HTTP submission response");
  }
  if (!("message_ref" in parsed)) {
    return "";
  }
  if (typeof parsed.message_ref !== "string") {
    throw new Error("mail: decode HTTP submission response");
  }
  return parsed.message_ref;
}

/** Returns a status line equivalent to Go's `http.Response.Status`. */
function responseStatusLine(response: Response): string {
  const statusText = response.statusText.trim() || STATUS_CODES[response.status] || "";
  return statusText === "" ? String(response.status) : `${response.status} ${statusText}`;
}

/** Builds the public refusal error from a non-202 response. */
function buildHttpError(response: Response, raw: Uint8Array, now: number): HTTPError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    parsed = undefined;
  }

  let code = "";
  let detail = "";
  let errorText = "";
  let smtp: SMTPError | undefined;
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    if ("code" in parsed && typeof parsed.code === "string") {
      code = parsed.code.trim();
    }
    if ("detail" in parsed && typeof parsed.detail === "string") {
      detail = parsed.detail.trim();
    }
    if ("error" in parsed && typeof parsed.error === "string") {
      errorText = parsed.error.trim();
    }
    if (
      "smtp" in parsed &&
      parsed.smtp !== null &&
      typeof parsed.smtp === "object" &&
      !Array.isArray(parsed.smtp)
    ) {
      const smtpBody = parsed.smtp;
      const smtpCode =
        "code" in smtpBody && typeof smtpBody.code === "number" && Number.isFinite(smtpBody.code)
          ? smtpBody.code
          : 0;
      const enhancedCode =
        "enhanced_code" in smtpBody &&
        typeof smtpBody.enhanced_code === "string" &&
        smtpBody.enhanced_code !== ""
          ? smtpBody.enhanced_code
          : undefined;
      const message =
        "message" in smtpBody && typeof smtpBody.message === "string" ? smtpBody.message : "";
      smtp = new SMTPError({ code: smtpCode, enhancedCode, message });
    }
  }

  if (detail === "") {
    detail = errorText;
  }
  if (detail === "" && smtp === undefined) {
    detail = responseStatusLine(response);
  }

  return new HTTPError({
    statusCode: response.status,
    code,
    detail,
    retryAfter: parseRetryAfter(response.headers.get("Retry-After"), now),
    smtp,
  });
}

/** Parses `Retry-After` as delta seconds or an HTTP date into milliseconds. */
function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed === "") {
    return undefined;
  }
  if (/^[+-]?\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(seconds) || seconds <= 0) {
      return undefined;
    }
    return seconds * 1000;
  }
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) {
    return undefined;
  }
  const delay = at - now;
  return delay > 0 ? delay : undefined;
}
