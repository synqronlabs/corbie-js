/**
 * UTF-8 helpers shared by the address parser.
 *
 * The platform `TextEncoder` keeps this path free of Node.js built-ins, so the
 * address entry also runs in browsers and edge runtimes.
 *
 * @internal
 */

const encoder = new TextEncoder();

/**
 * Returns the number of UTF-8 octets in a string.
 *
 * @param value - The text to measure.
 * @returns The UTF-8 byte length.
 *
 * @internal
 */
export function utf8Length(value: string): number {
  return encoder.encode(value).length;
}

/**
 * Encodes a string as UTF-8 bytes.
 *
 * @param value - The text to encode.
 * @returns The UTF-8 bytes.
 *
 * @internal
 */
export function utf8Bytes(value: string): Uint8Array {
  return encoder.encode(value);
}
