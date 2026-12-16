/**
 * Explicit HTTPS submission client.
 */

import { Client, type HttpClientAddressOptions, type HttpClientOptions } from "./client.js";

/**
 * A {@link Client} configured for the Corbie HTTPS submission endpoint
 * (`POST /v1/messages`).
 *
 * It supports a subset of SMTP: raw-message submission only, no per-recipient
 * result detail, and no `DELIVERBY`, `REQUIRETLS`, or DSN envelope parameters.
 * Use {@link Client} with a `baseUrl` option for the same transport without
 * this constructor; prefer SMTP when the environment can speak it.
 *
 * @example
 * ```ts
 * const client = new HttpClient({
 *   baseUrl: "https://smtp.corbie.mx",
 *   username: "crb_tx_ab12cd34ef56",
 *   secret,
 * });
 * const result = await client.send(message);
 * await client.close();
 * ```
 *
 * @public
 */
export class HttpClient extends Client {
  /**
   * @param options - The HTTPS base URL (or host and optional port),
   * credentials, and transport options.
   * @throws `Error` When required options are missing or invalid.
   */
  constructor(options: HttpClientOptions | HttpClientAddressOptions) {
    super(toHttpClientOptions(options));
  }
}

/** Validates and normalizes HTTP client options into the base-URL form. */
function toHttpClientOptions(
  options: HttpClientOptions | HttpClientAddressOptions,
): HttpClientOptions {
  if (options === null || typeof options !== "object") {
    throw new Error("mail: options are required");
  }
  if ("baseUrl" in options && typeof options.baseUrl === "string") {
    if ("host" in options && options.host !== undefined) {
      throw new Error("mail: use either host or baseUrl, not both");
    }
    return {
      baseUrl: options.baseUrl,
      username: options.username,
      secret: options.secret,
      fetch: options.fetch,
      timeout: options.timeout,
    };
  }
  if (!("host" in options) || typeof options.host !== "string") {
    throw new Error("mail: HTTP submission base URL is required (use baseUrl or host)");
  }
  const host = options.host.trim();
  if (host === "") {
    throw new Error("mail: HTTP submission host is required");
  }
  if (host.includes("://")) {
    throw new Error(`mail: invalid HTTP submission host ${JSON.stringify(host)}`);
  }
  const port = options.port ?? 443;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`mail: invalid server port ${port}`);
  }
  let authority = host;
  if (host.includes(":") && !host.startsWith("[")) {
    authority = `[${host}]`;
  }
  if (port !== 443) {
    authority = `${authority}:${port}`;
  }
  return {
    baseUrl: `https://${authority}`,
    username: options.username,
    secret: options.secret,
    fetch: options.fetch,
    timeout: options.timeout,
  };
}
