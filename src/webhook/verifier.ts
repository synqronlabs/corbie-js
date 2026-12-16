/**
 * Corbie request signature verification.
 *
 * Routing scripts call tenant endpoints with `corbie.http`, and a listener
 * webhook subscription POSTs client notification events to an endpoint. Corbie
 * signs every call with the endpoint's key. A receiver verifies the request
 * with a {@link Verifier} and then parses its own payload; a notification
 * delivery can also be verified and decoded with {@link Verifier.verifyEvent}.
 */

import { Buffer } from "node:buffer";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { readBoundedBody } from "../internal/body.js";
import { decodeEvent as decodeNotificationEvent } from "../notify/decode.js";
import type { NotificationEvent } from "../notify/event.js";
import { InvalidSignatureError, PayloadTooLargeError, WebhookRequestError } from "./errors.js";

/**
 * The Corbie signature headers.
 *
 * HTTP header names are case-insensitive; these constants carry the canonical
 * spelling used by Corbie.
 *
 * The listener and revision headers identify the script call, and the event
 * header names a notification webhook delivery's type. They are not part of the
 * signed canonical request; treat them as context, not as an authorization
 * decision.
 *
 * @public
 */
export const webhookHeaders = {
  /** The request ID, which is a fresh UUID for every call. */
  webhookId: "X-Corbie-Webhook-ID",
  /** The Unix signing time in seconds. */
  timestamp: "X-Corbie-Timestamp",
  /** The `sha256=<hex>` HMAC. */
  signature: "X-Corbie-Signature",
  /** The signing key ID. */
  signatureKid: "X-Corbie-Signature-Kid",
  /** The listener whose routing script made the call. */
  listener: "X-Corbie-Listener",
  /** The script revision that made the call. */
  revision: "X-Corbie-Revision",
  /**
   * The notification event type on a webhook subscription delivery:
   * `accepted`, `attempt`, or `fault`. Not signed.
   */
  event: "X-Corbie-Event",
} as const;

/**
 * Decodes a notification webhook delivery body.
 *
 * `kind` is the value of {@link webhookHeaders.event}; when it is omitted or
 * not recognized, the body is probed for its shape.
 *
 * @param kind - The event type header value, or an empty string to probe.
 * @param body - The raw JSON delivery body.
 * @returns The decoded notification event.
 * @throws `DecodeError` From `@corbie-js/mail/notify` when the body cannot be
 * decoded.
 *
 * @public
 */
export function decodeEvent(kind: string, body: Uint8Array): NotificationEvent {
  return decodeNotificationEvent(kind, body);
}

/** Options for a {@link Verifier}. @public */
export interface VerifierOptions {
  /** The signing secret, used as literal bytes and not decoded. */
  readonly secret?: string;
  /** Per-key secrets for key rotation, keyed by signing key ID. */
  readonly keys?: ReadonlyMap<string, string>;
  /** The maximum accepted clock skew in milliseconds. Defaults to 5 minutes; `0` disables the check. */
  readonly tolerance?: number;
  /** The maximum request body size in bytes. Defaults to 1 MiB. */
  readonly maxBodyBytes?: number;
}

/** Per-call options for verification. @public */
export interface VerifyOptions {
  /** Cancels the body read. */
  readonly signal?: AbortSignal;
}

/**
 * Framework-independent request primitives.
 *
 * HTTP frameworks that do not use the Fetch API expose their request as
 * separate fields; pass them to {@link Verifier.verify}. The body must be the
 * exact raw bytes of the request; a parsed JSON body cannot be verified.
 *
 * @public
 */
export interface WebhookRequestParts {
  /** The HTTP method, for example `POST`. */
  readonly method: string;
  /** The public, absolute request URL, including any proxy-forwarded scheme and host. */
  readonly url: string;
  /** The request headers. */
  readonly headers: Headers | Record<string, string | readonly string[] | undefined>;
  /** The exact raw request body. */
  readonly body: Uint8Array;
}

const DEFAULT_TOLERANCE = 5 * 60 * 1000;
const DEFAULT_MAX_BODY_BYTES = 1 << 20;

/**
 * Verifies the signature of a Corbie endpoint request.
 *
 * This verifies signed `corbie.http` calls and signed notification webhook
 * deliveries. An endpoint configured with a stored credential is called with
 * that credential header instead and carries no `X-Corbie-*` headers;
 * authenticate it yourself.
 *
 * A verifier is safe for concurrent use once constructed. Configure it with a
 * signing secret or with per-key secrets for rotation.
 *
 * @example
 * ```ts
 * const secret = process.env.CORBIE_ENDPOINT_SECRET;
 * if (secret === undefined || secret === "") {
 *   throw new Error("CORBIE_ENDPOINT_SECRET is required");
 * }
 *
 * const verifier = new Verifier({ secret });
 * await verifier.verify(request);
 * const payload = await request.json();
 * ```
 *
 * @public
 */
export class Verifier {
  private readonly secret: string | undefined;
  private readonly keys: ReadonlyMap<string, string>;
  private readonly tolerance: number;
  private readonly maxBodyBytes: number;

  /**
   * @param options - The signing secret and verification limits.
   * @throws `Error` When no secret is provided or an option is invalid.
   */
  constructor(options: VerifierOptions = {}) {
    const keys = new Map<string, string>();
    for (const [kid, secret] of options.keys ?? []) {
      if (kid.trim() === "") {
        throw new Error("webhook: signing key ID must not be empty");
      }
      if (secret === "") {
        throw new Error("webhook: signing secret must not be empty");
      }
      keys.set(kid, secret);
    }

    const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
    if (tolerance < 0) {
      throw new Error("webhook: tolerance must not be negative");
    }
    const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    if (!Number.isInteger(maxBodyBytes) || maxBodyBytes <= 0) {
      throw new Error("webhook: maximum body size must be positive");
    }

    const secret = options.secret;
    if ((secret === undefined || secret === "") && keys.size === 0) {
      throw new Error("webhook: a signing secret is required");
    }
    if (secret !== undefined && secret === "") {
      throw new Error("webhook: signing secret must not be empty");
    }

    this.secret = secret;
    this.keys = keys;
    this.tolerance = tolerance;
    this.maxBodyBytes = maxBodyBytes;
  }

  /**
   * Verifies a request's signature.
   *
   * Accepts a Fetch API `Request`, or the framework-independent
   * {@link WebhookRequestParts}. A `Request` body is read from a clone, so the
   * caller can still read the original request body afterwards. The canonical
   * host and request target come from the request URL; behind a proxy that
   * rewrites the host, pass the public URL the sender called.
   *
   * @param request - The incoming request, or its framework-independent fields.
   * @param options - An optional cancellation signal for the body read. Ignored
   * for {@link WebhookRequestParts}, which is already in memory.
   * @throws {@link InvalidSignatureError} When the signature does not match.
   * @throws {@link WebhookRequestError} When required headers are missing, the
   * timestamp is stale, the URL is invalid, or the signing key is unknown.
   * @throws {@link PayloadTooLargeError} When the body exceeds the configured
   * limit.
   */
  async verify(request: Request | WebhookRequestParts, options: VerifyOptions = {}): Promise<void> {
    await this.verifiedRequest(request, options);
  }

  /**
   * Verifies a webhook subscription delivery and decodes its notification
   * event.
   *
   * The event type comes from `X-Corbie-Event` (`webhookHeaders.event`) and the
   * body is the same notification JSON a worker receives from the client
   * notification stream. The signature is checked exactly as in
   * {@link Verifier.verify}, and a `Request` body remains readable for
   * inspection. A missing event header or an undecodable body throws a
   * {@link WebhookRequestError} with status `400`; a decode failure is its
   * `cause`.
   *
   * @param request - The incoming request, or its framework-independent fields.
   * @param options - An optional cancellation signal for the body read.
   * @returns The decoded notification event.
   * @throws {@link InvalidSignatureError} When the signature does not match.
   * @throws {@link WebhookRequestError} When headers are missing, the timestamp
   * is stale, the URL is invalid, the signing key is unknown, or the event
   * header/body cannot be decoded.
   * @throws {@link PayloadTooLargeError} When the body exceeds the configured
   * limit.
   *
   * @public
   */
  async verifyEvent(
    request: Request | WebhookRequestParts,
    options: VerifyOptions = {},
  ): Promise<NotificationEvent> {
    const { body, headers } = await this.verifiedRequest(request, options);
    const kind = headers.get(webhookHeaders.event)?.trim() ?? "";
    if (kind === "") {
      throw new WebhookRequestError("webhook: missing event header");
    }
    try {
      return decodeEvent(kind, body);
    } catch (cause) {
      throw new WebhookRequestError("webhook: decode event body", cause);
    }
  }

  /**
   * An alias for {@link Verifier.verifyEvent}.
   *
   * @param request - The incoming request, or its framework-independent fields.
   * @param options - An optional cancellation signal for the body read.
   * @returns The decoded notification event.
   *
   * @public
   */
  verifyNotification(
    request: Request | WebhookRequestParts,
    options: VerifyOptions = {},
  ): Promise<NotificationEvent> {
    return this.verifyEvent(request, options);
  }

  /** Reads a bounded body and verifies the signature headers. */
  private async verifiedRequest(
    request: Request | WebhookRequestParts,
    options: VerifyOptions,
  ): Promise<{ readonly body: Uint8Array; readonly headers: Headers }> {
    if (request instanceof Request) {
      const body = await this.readBody(request, options.signal);
      const headers = request.headers;
      this.check(request.method, new URL(request.url), headers, body);
      return { body, headers };
    }

    if (request.body.byteLength > this.maxBodyBytes) {
      throw new PayloadTooLargeError(`webhook: request body exceeds ${this.maxBodyBytes} bytes`);
    }
    let url: URL;
    try {
      url = new URL(request.url);
    } catch (cause) {
      throw new WebhookRequestError("webhook: invalid request URL", cause);
    }
    const headers = headersFromParts(request.headers);
    this.check(request.method, url, headers, request.body);
    return { body: request.body, headers };
  }

  private async readBody(request: Request, signal?: AbortSignal): Promise<Uint8Array> {
    const clone = request.clone();
    return readBoundedBody({
      stream: clone.body,
      limit: this.maxBodyBytes,
      signal,
      label: "webhook: request body",
      tooLarge: (message) => new PayloadTooLargeError(message),
    });
  }

  private check(method: string, url: URL, headers: Headers, body: Uint8Array): void {
    const webhookId = headers.get(webhookHeaders.webhookId)?.trim() ?? "";
    if (webhookId === "") {
      throw new WebhookRequestError("webhook: missing webhook ID header");
    }
    const timestamp = headers.get(webhookHeaders.timestamp)?.trim() ?? "";
    if (timestamp === "") {
      throw new WebhookRequestError("webhook: missing timestamp header");
    }
    const signature = headers.get(webhookHeaders.signature)?.trim() ?? "";
    if (signature === "") {
      throw new WebhookRequestError("webhook: missing signature header");
    }

    if (this.tolerance > 0) {
      if (!/^\d+$/.test(timestamp)) {
        throw new WebhookRequestError(`webhook: invalid timestamp ${JSON.stringify(timestamp)}`);
      }
      const skew = Math.abs(Date.now() - Number.parseInt(timestamp, 10) * 1000);
      if (skew > this.tolerance) {
        throw new WebhookRequestError("webhook: timestamp is outside the accepted clock skew");
      }
    }

    const secret = this.secretFor(headers.get(webhookHeaders.signatureKid));

    const scheme = "sha256=";
    if (!signature.startsWith(scheme)) {
      throw new WebhookRequestError("webhook: unsupported signature algorithm");
    }
    const provided = decodeHex(signature.slice(scheme.length));
    if (provided === undefined) {
      throw new WebhookRequestError("webhook: malformed signature");
    }

    const expected = signRequest(secret, { method, url, timestamp, webhookId, body });
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      throw new InvalidSignatureError();
    }
  }

  private secretFor(kid: string | null): string {
    const value = (kid ?? "").trim();
    if (this.keys.size > 0) {
      if (value === "") {
        throw new WebhookRequestError("webhook: missing signature key ID");
      }
      const secret = this.keys.get(value);
      if (secret === undefined) {
        throw new WebhookRequestError(`webhook: unknown signature key ID ${JSON.stringify(value)}`);
      }
      return secret;
    }
    return this.secret ?? "";
  }
}

/** The inputs to the canonical signature string. */
interface SignatureInput {
  readonly method: string;
  readonly url: URL;
  readonly timestamp: string;
  readonly webhookId: string;
  readonly body: Uint8Array;
}

/** Computes the expected HMAC over the canonical request string. */
function signRequest(secret: string, input: SignatureInput): Buffer {
  const bodyHash = createHash("sha256").update(input.body).digest("hex");
  const canonical = [
    input.timestamp,
    input.webhookId,
    input.method,
    input.url.host.toLowerCase(),
    canonicalTarget(input.url),
    bodyHash,
  ].join("\n");
  return createHmac("sha256", secret).update(canonical).digest();
}

/** Returns the escaped path plus the raw query, or `/`. */
function canonicalTarget(url: URL): string {
  let value = url.pathname === "" ? "/" : url.pathname;
  if (url.search !== "") {
    value += url.search;
  }
  return value;
}

/** Copies framework request headers into a case-insensitive `Headers`. */
function headersFromParts(
  headers: Headers | Record<string, string | readonly string[] | undefined>,
): Headers {
  const result = new Headers();
  if (headers instanceof Headers) {
    for (const [name, value] of headers) {
      result.append(name, value);
    }
    return result;
  }
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      result.set(name, value);
    } else if (value !== undefined) {
      for (const item of value) {
        result.append(name, item);
      }
    }
  }
  return result;
}

/** Decodes a lowercase or uppercase hex string, or returns `undefined`. */
function decodeHex(value: string): Buffer | undefined {
  if (value.length === 0 || value.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(value)) {
    return undefined;
  }
  return Buffer.from(value, "hex");
}
