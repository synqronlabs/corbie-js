import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import {
  Client,
  HTTPError,
  HttpClient,
  SMTPError,
  SubmissionError,
  type FetchLike,
  type HttpClientOptions,
} from "./index.js";
import { Message } from "./message.js";

interface CapturedRequest {
  readonly url: string;
  readonly method: string | undefined;
  readonly headers: Headers;
  readonly body: Uint8Array;
  readonly duplex: string | undefined;
  readonly signal: AbortSignal | undefined;
}

/** Yields raw message chunks for the streaming sendRaw test. */
async function* streamChunks(): AsyncGenerator<Uint8Array> {
  yield new TextEncoder().encode("Subject: Stream\r\n\r\n");
  yield new TextEncoder().encode("chunked body");
}

async function requestBodyBytes(body: RequestInit["body"]): Promise<Uint8Array> {
  if (body === null || body === undefined) {
    return new Uint8Array();
  }
  if (body instanceof Uint8Array) {
    return body;
  }
  if (body instanceof ReadableStream) {
    return new Uint8Array(await new Response(body).arrayBuffer());
  }
  if (typeof body === "string") {
    return new TextEncoder().encode(body);
  }
  throw new Error(`unexpected body type: ${Object.prototype.toString.call(body)}`);
}

function captureFetch(handler: (request: CapturedRequest) => Response | Promise<Response>): {
  fetch: FetchLike;
  requests: CapturedRequest[];
} {
  const requests: CapturedRequest[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const body = await requestBodyBytes(init?.body);
    const streamingInit = init as (RequestInit & { readonly duplex?: string }) | undefined;
    const request: CapturedRequest = {
      url,
      method: init?.method,
      headers: new Headers(init?.headers),
      body,
      duplex: streamingInit?.duplex,
      signal: init?.signal ?? undefined,
    };
    requests.push(request);
    return handler(request);
  };
  return { fetch: fetchImpl, requests };
}

function acceptedResponse(messageRef: string): Response {
  return new Response(JSON.stringify({ message_ref: messageRef }), {
    status: 202,
    statusText: "Accepted",
    headers: { "Content-Type": "application/json" },
  });
}

const credentials = {
  username: "crb_tx_ab12cd34ef56",
  secret: "supersecret",
};

function basicAuth(username: string, secret: string): string {
  return `Basic ${Buffer.from(`${username}:${secret}`, "utf8").toString("base64")}`;
}

describe("HTTPS client options", () => {
  it.each([
    [{ baseUrl: "", ...credentials }, /base URL/],
    [{ baseUrl: "ftp://smtp.example.com", ...credentials }, /http or https/],
    [{ baseUrl: "not a url", ...credentials }, /parse HTTP submission base URL/],
    [{ baseUrl: "https://smtp.example.com", username: "", secret: "s" }, /username/],
    [{ baseUrl: "https://smtp.example.com", username: "u", secret: "" }, /secret/],
    [{ baseUrl: "https://smtp.example.com", ...credentials, timeout: 0 }, /timeout/],
    [{ baseUrl: "https://smtp.example.com", ...credentials, fetch: null }, /fetch/],
  ])("rejects invalid options %#", (options, pattern) => {
    expect(() => new Client(options as unknown as HttpClientOptions)).toThrow(pattern);
  });

  it("rejects both host and baseUrl", () => {
    expect(
      () =>
        new Client({
          host: "smtp.example.com",
          baseUrl: "https://smtp.example.com",
          ...credentials,
        } as HttpClientOptions & { readonly host: string }),
    ).toThrow(/either host or baseUrl/);
  });

  it("selects HTTPS when baseUrl is set", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref-1"));
    const client = new Client({
      baseUrl: "https://smtp.example.com",
      ...credentials,
      fetch,
    });

    const result = await client.send(
      new Message().from("sender@example.com").to("recipient@example.com").text("body"),
    );
    expect(result.messageRef).toBe("ref-1");
    expect(requests).toHaveLength(1);
    await client.close();
  });

  it("creates an explicit HttpClient from a base URL", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref-2"));
    const client = new HttpClient({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    const result = await client.send(
      new Message().from("sender@example.com").to("recipient@example.com").text("body"),
    );
    expect(result.messageRef).toBe("ref-2");
    expect(requests[0]?.url).toBe(
      "https://smtp.example.com/v1/messages?from=sender%40example.com&to=recipient%40example.com",
    );
  });

  it("derives an HTTPS URL from host and optional port on HttpClient", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref-3"));
    const defaultPort = new HttpClient({
      host: "smtp.example.com",
      ...credentials,
      fetch,
    });
    await defaultPort.send(
      new Message().from("sender@example.com").to("recipient@example.com").text("body"),
    );
    expect(requests[0]?.url).toContain("https://smtp.example.com/v1/messages?");

    const explicitPort = new HttpClient({
      host: "smtp.example.com",
      port: 8443,
      ...credentials,
      fetch,
    });
    await explicitPort.send(
      new Message().from("sender@example.com").to("recipient@example.com").text("body"),
    );
    expect(requests[1]?.url).toContain("https://smtp.example.com:8443/v1/messages?");
  });

  it.each([
    [{ host: "", ...credentials }, /host/],
    [{ host: "smtp.example.com", port: 0, ...credentials }, /port/],
    [{ host: "smtp.example.com", port: 70000, ...credentials }, /port/],
    [{ host: "https://smtp.example.com", ...credentials }, /invalid HTTP submission host/],
    [{ host: "smtp.example.com", username: "", secret: "s" }, /username/],
  ])("rejects invalid HttpClient address options %#", (options, pattern) => {
    expect(() => new HttpClient(options as never)).toThrow(pattern);
  });

  it("requires a base URL or host", () => {
    expect(() => new HttpClient({ ...credentials } as never)).toThrow(/base URL|host/);
  });
});

describe("HTTPS send", () => {
  it("posts the serialized message with Basic auth and envelope query", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref-1"));
    const client = new Client({
      baseUrl: "https://smtp.example.com/",
      ...credentials,
      fetch,
    });

    const result = await client.send(
      new Message()
        .from("sender@example.com")
        .to("a@example.com")
        .bcc("b@example.com")
        .subject("Hello")
        .text("hello body"),
    );

    const request = requests[0];
    if (request === undefined) {
      throw new Error("expected a request");
    }
    expect(request.method).toBe("POST");
    expect(request.headers.get("Content-Type")).toBe("message/rfc822");
    expect(request.headers.get("Accept")).toBe("application/json");
    expect(request.headers.get("Authorization")).toBe(
      basicAuth(credentials.username, credentials.secret),
    );

    const url = new URL(request.url);
    expect(url.origin).toBe("https://smtp.example.com");
    expect(url.pathname).toBe("/v1/messages");
    expect(url.searchParams.getAll("from")).toEqual(["sender@example.com"]);
    expect(url.searchParams.getAll("to")).toEqual(["a@example.com", "b@example.com"]);

    const text = new TextDecoder().decode(request.body);
    expect(text).toContain("From: sender@example.com");
    expect(text).toContain("To: a@example.com");
    expect(text).toContain("Subject: Hello");
    expect(text).toContain("hello body");
    expect(text).not.toContain("Bcc:");

    expect(result).toEqual({
      messageRef: "ref-1",
      code: 202,
      message: "202 Accepted",
      recipients: [],
    });
  });

  it("preserves a base path and existing query parameters", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref"));
    const client = new Client({
      baseUrl: "https://smtp.example.com/prefix?tenant=acme",
      ...credentials,
      fetch,
    });

    await client.send(
      new Message().from("sender@example.com").to("recipient@example.com").text("body"),
    );

    const url = new URL(requests[0]?.url ?? "");
    expect(url.pathname).toBe("/prefix/v1/messages");
    expect(url.searchParams.get("tenant")).toBe("acme");
    expect(url.searchParams.get("from")).toBe("sender@example.com");
    expect(url.searchParams.get("to")).toBe("recipient@example.com");
  });

  it("keeps an explicit /v1/messages path", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref"));
    const client = new Client({
      baseUrl: "https://smtp.example.com/v1/messages/",
      ...credentials,
      fetch,
    });
    await client.send(
      new Message().from("sender@example.com").to("recipient@example.com").text("body"),
    );
    expect(new URL(requests[0]?.url ?? "").pathname).toBe("/v1/messages");
  });

  it("returns an empty message reference for an empty 202 body", async () => {
    const { fetch } = captureFetch(
      () => new Response(null, { status: 202, statusText: "Accepted" }),
    );
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    const result = await client.send(
      new Message().from("sender@example.com").to("recipient@example.com").text("body"),
    );
    expect(result.messageRef).toBe("");
    expect(result.code).toBe(202);
  });

  it("rejects malformed 202 JSON", async () => {
    const { fetch } = captureFetch(() => new Response("{", { status: 202 }));
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });
    await expect(
      client.send(
        new Message().from("sender@example.com").to("recipient@example.com").text("body"),
      ),
    ).rejects.toThrow(/decode HTTP submission response/);
  });

  it("rejects a message that fails to build before fetching", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref"));
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    await expect(
      client.send(new Message().to("recipient@example.com").text("body")),
    ).rejects.toThrow(/build message/);
    expect(requests).toHaveLength(0);
  });
});

describe("HTTPS sendRaw", () => {
  const raw = "From: sender@example.com\r\nTo: recipient@example.com\r\n\r\nbody\r\n";

  it("supports a null sender and raw bytes", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref-raw"));
    const client = new Client({ baseUrl: "https://smtp.example.com/", ...credentials, fetch });

    const result = await client.sendRaw(
      { to: ["recipient@example.com"] },
      new TextEncoder().encode(raw),
    );

    const request = requests[0];
    if (request === undefined) {
      throw new Error("expected a request");
    }
    const url = new URL(request.url);
    expect(url.searchParams.getAll("from")).toEqual([""]);
    expect(url.searchParams.getAll("to")).toEqual(["recipient@example.com"]);
    expect(new TextDecoder().decode(request.body)).toBe(raw);
    expect(result.messageRef).toBe("ref-raw");
  });

  it("normalizes envelope addresses to bare mailbox paths", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref"));
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    await client.sendRaw(
      {
        from: "Acme <Sender@Example.COM>",
        to: ["Customer <customer@example.com>"],
      },
      new TextEncoder().encode(raw),
    );

    const url = new URL(requests[0]?.url ?? "");
    expect(url.searchParams.get("from")).toBe("Sender@example.com");
    expect(url.searchParams.get("to")).toBe("customer@example.com");
  });

  it("streams async iterable message chunks", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref-stream"));
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    const result = await client.sendRaw(
      { from: "sender@example.com", to: ["recipient@example.com"] },
      streamChunks(),
    );

    expect(result.messageRef).toBe("ref-stream");
    expect(requests[0]?.duplex).toBe("half");
    expect(new TextDecoder().decode(requests[0]?.body)).toBe("Subject: Stream\r\n\r\nchunked body");
  });

  it("rejects an envelope without recipients", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref"));
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    await expect(
      client.sendRaw({ from: "sender@example.com", to: [] }, new TextEncoder().encode(raw)),
    ).rejects.toThrow(/at least one recipient/i);
    expect(requests).toHaveLength(0);
  });

  it("rejects SMTP-only send options without fetching", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref"));
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });
    const message = new Message()
      .from("sender@example.com")
      .to("recipient@example.com")
      .text("body");

    await Promise.all(
      [
        { deliveryBy: { seconds: 3600, mode: "R" as const } },
        { requireTls: true },
        { dsnRet: "FULL" as const },
        { envid: "order-42" },
        { extensionParams: new Map([["X-CUSTOM", "value"]]) },
      ].map((options) => expect(client.send(message, options)).rejects.toThrow(/does not support/)),
    );
    expect(requests).toHaveLength(0);
  });

  it("rejects per-recipient DSN envelope parameters without fetching", async () => {
    const { fetch, requests } = captureFetch(() => acceptedResponse("ref"));
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    await expect(
      client.sendRaw(
        {
          from: "sender@example.com",
          to: [{ address: "recipient@example.com", notify: ["FAILURE"] }],
        },
        new TextEncoder().encode(raw),
      ),
    ).rejects.toThrow(/does not support/);
    await expect(
      client.sendRaw(
        {
          from: "sender@example.com",
          to: [{ address: "recipient@example.com", orcpt: "original@example.com" }],
        },
        new TextEncoder().encode(raw),
      ),
    ).rejects.toThrow(/does not support/);
    expect(requests).toHaveLength(0);
  });

  it("wraps transport failures with a cause", async () => {
    const failure = new Error("network down");
    const client = new Client({
      baseUrl: "https://smtp.example.com",
      ...credentials,
      fetch: async () => {
        throw failure;
      },
    });

    const error = await client
      .sendRaw(
        { from: "sender@example.com", to: ["recipient@example.com"] },
        new TextEncoder().encode(raw),
      )
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/submit over HTTPS/);
    expect((error as Error).cause).toBe(failure);
  });
});

describe("HTTPError mapping", () => {
  it("maps a permanent SMTP refusal with Retry-After", async () => {
    const { fetch } = captureFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "not_permitted",
            detail: "sender domain is not granted",
            smtp: { code: 550, enhanced_code: "5.7.1", message: "sender domain is not granted" },
          }),
          {
            status: 403,
            statusText: "Forbidden",
            headers: { "Content-Type": "application/json", "Retry-After": "60" },
          },
        ),
    );
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    const error = await client
      .send(new Message().from("sender@example.com").to("recipient@example.com").text("body"))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HTTPError);
    expect(error).toBeInstanceOf(SubmissionError);
    const httpError = error as HTTPError;
    expect(httpError.name).toBe("HTTPError");
    expect(httpError.statusCode).toBe(403);
    expect(httpError.code).toBe("not_permitted");
    expect(httpError.detail).toBe("sender domain is not granted");
    expect(httpError.retryAfter).toBe(60_000);
    expect(httpError.retryable).toBe(false);
    expect(httpError.permanent).toBe(true);
    expect(httpError.smtp).toBeInstanceOf(SMTPError);
    expect(httpError.smtp?.code).toBe(550);
    expect(httpError.smtp?.enhancedCode).toBe("5.7.1");
    expect(httpError.cause).toBe(httpError.smtp);
    expect(httpError.message).toBe(
      "mail: HTTP submission 403 not_permitted: sender domain is not granted",
    );
  });

  it("marks 429 retryable and not permanent", async () => {
    const { fetch } = captureFetch(
      () =>
        new Response(JSON.stringify({ code: "rate_limited", detail: "slow down" }), {
          status: 429,
          statusText: "Too Many Requests",
        }),
    );
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    const error = (await client
      .sendRaw(
        { from: "sender@example.com", to: ["recipient@example.com"] },
        new TextEncoder().encode("msg"),
      )
      .catch((caught: unknown) => caught)) as HTTPError;

    expect(error).toBeInstanceOf(HTTPError);
    expect(error.retryable).toBe(true);
    expect(error.permanent).toBe(false);
    expect(error.smtp).toBeUndefined();
  });

  it("classifies a wrapped transient SMTP reply as not permanent", async () => {
    const { fetch } = captureFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "temporarily_refused",
            detail: "try later",
            smtp: { code: 451, enhanced_code: "4.3.0", message: "try later" },
          }),
          { status: 503, statusText: "Service Unavailable" },
        ),
    );
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    const error = (await client
      .sendRaw(
        { from: "sender@example.com", to: ["recipient@example.com"] },
        new TextEncoder().encode("msg"),
      )
      .catch((caught: unknown) => caught)) as HTTPError;

    expect(error).toBeInstanceOf(HTTPError);
    expect(error.retryable).toBe(true);
    expect(error.permanent).toBe(false);
    expect(error.smtp?.transient).toBe(true);
  });

  it("uses the status line when the error body is empty", async () => {
    const { fetch } = captureFetch(
      () => new Response("", { status: 400, statusText: "Bad Request" }),
    );
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    const error = (await client
      .sendRaw(
        { from: "sender@example.com", to: ["recipient@example.com"] },
        new TextEncoder().encode("msg"),
      )
      .catch((caught: unknown) => caught)) as HTTPError;

    expect(error).toBeInstanceOf(HTTPError);
    expect(error.detail).toBe("400 Bad Request");
    expect(error.permanent).toBe(true);
    expect(error.retryable).toBe(false);
  });

  it("falls back to the error field for the detail", async () => {
    const { fetch } = captureFetch(
      () =>
        new Response(JSON.stringify({ error: "legacy detail" }), {
          status: 415,
          statusText: "Unsupported Media Type",
        }),
    );
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    const error = (await client
      .sendRaw(
        { from: "sender@example.com", to: ["recipient@example.com"] },
        new TextEncoder().encode("msg"),
      )
      .catch((caught: unknown) => caught)) as HTTPError;

    expect(error.detail).toBe("legacy detail");
  });

  it("parses Retry-After as an HTTP date", async () => {
    const future = new Date(Date.now() + 30_000).toUTCString();
    const { fetch } = captureFetch(
      () =>
        new Response(JSON.stringify({ code: "rate_limited" }), {
          status: 429,
          headers: { "Retry-After": future },
        }),
    );
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    const error = (await client
      .sendRaw(
        { from: "sender@example.com", to: ["recipient@example.com"] },
        new TextEncoder().encode("msg"),
      )
      .catch((caught: unknown) => caught)) as HTTPError;
    expect(error.retryAfter).toBeGreaterThan(0);
    expect(error.retryAfter).toBeLessThanOrEqual(30_000);
  });

  it("rejects an oversized response body", async () => {
    const { fetch } = captureFetch(
      () => new Response(new Uint8Array((1 << 20) + 1), { status: 202 }),
    );
    const client = new Client({ baseUrl: "https://smtp.example.com", ...credentials, fetch });

    await expect(
      client.sendRaw(
        { from: "sender@example.com", to: ["recipient@example.com"] },
        new TextEncoder().encode("msg"),
      ),
    ).rejects.toThrow(/exceeds/);
  });
});

describe("HTTPS cancellation and close", () => {
  it("closes a client with no pooled connections", async () => {
    const client = new Client({
      baseUrl: "https://smtp.example.com",
      ...credentials,
      fetch: async () => acceptedResponse("ref"),
    });
    await expect(client.close()).resolves.toBeUndefined();
    await expect(client.close()).resolves.toBeUndefined();
  });

  it("forwards cancellation to the fetch signal", async () => {
    let signal: AbortSignal | undefined;
    const client = new Client({
      baseUrl: "https://smtp.example.com",
      ...credentials,
      fetch: async (_url, init) => {
        signal = init?.signal ?? undefined;
        return await new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      },
    });
    const controller = new AbortController();
    const sending = client.sendRaw(
      { from: "sender@example.com", to: ["recipient@example.com"] },
      new TextEncoder().encode("msg"),
      { signal: controller.signal },
    );
    controller.abort(new Error("caller stopped"));
    await expect(sending).rejects.toThrow(/submit over HTTPS/);
    expect(signal?.aborted).toBe(true);
  });
});
