/**
 * Base64 codec for RFC 2047 encoded words.
 *
 * The browser globals `btoa` and `atob` are available in Node.js 20 and every
 * modern browser, so encoded-word handling does not need `node:buffer`.
 *
 * @internal
 */

/** The largest byte range converted to a binary string in one call. */
const CHUNK_SIZE = 0x8000;

/**
 * Encodes bytes as standard Base64.
 *
 * @param bytes - The bytes to encode.
 * @returns The Base64 text, with padding.
 *
 * @internal
 */
export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK_SIZE));
  }
  return btoa(binary);
}

/**
 * Decodes a strict, canonical Base64 payload.
 *
 * @param payload - The Base64 text.
 * @returns The decoded bytes, or `undefined` when the payload is malformed or
 * not canonical.
 *
 * @internal
 */
export function decodeBase64(payload: string): Uint8Array | undefined {
  if (payload === "") {
    return new Uint8Array(0);
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload) || payload.length % 4 !== 0) {
    return undefined;
  }
  let binary: string;
  try {
    binary = atob(payload);
  } catch {
    return undefined;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  if (encodeBase64(bytes) !== payload) {
    return undefined;
  }
  return bytes;
}
