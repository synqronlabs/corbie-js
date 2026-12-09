import { describe, expect, it } from "vitest";

import { AddressError, addressErrorKind, parseAddress, parseAddressList } from "./index.js";

describe("address entry", () => {
  it("parses and normalizes mailboxes", () => {
    const mailbox = parseAddress("Acme <Noreply@例え.jp>");
    expect(mailbox.localPart).toBe("Noreply");
    expect(mailbox.domain).toBe("xn--r8jz45g.jp");
    expect(mailbox.displayName).toBe("Acme");
    expect(parseAddressList('"Doe, John" <j@example.com>, a@example.com')).toHaveLength(2);
  });

  it("decodes RFC 2047 display names", () => {
    const mailbox = parseAddress("=?UTF-8?B?QWNtZQ==?= <a@example.com>");
    expect(mailbox.displayName).toBe("Acme");
  });

  it("reports stable error kinds", () => {
    let thrown: unknown;
    try {
      parseAddress("user@例え-.jp");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AddressError);
    expect((thrown as AddressError).kind).toBe(addressErrorKind.invalidDomain);
  });

  it("counts octets in UTF-8", () => {
    expect(() => parseAddress(`${"é".repeat(33)}@example.com`)).toThrow(AddressError);
  });
});
