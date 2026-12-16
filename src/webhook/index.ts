/**
 * Endpoint request verification for routing-script `corbie.http` calls and
 * notification webhook deliveries.
 *
 * Routing scripts call tenant-registered endpoints with `corbie.http`, and
 * listener webhook subscriptions POST client notification events to endpoints.
 * Corbie signs every call with the endpoint's signing secret. A `corbie.http`
 * body is defined by the script; a notification delivery body is a client
 * notification event.
 *
 * ```ts
 * import { Verifier } from "@corbie-js/mail/webhook";
 *
 * const verifier = new Verifier({ secret });
 *
 * export default {
 *   async fetch(request: Request) {
 *     await verifier.verify(request);
 *     const payload = await request.json();
 *     // ...
 *     return new Response(null, { status: 204 });
 *   },
 * };
 * ```
 *
 * For a notification webhook delivery, use `Verifier.verifyEvent` to verify the
 * signature and decode the event from the `X-Corbie-Event` header and JSON
 * body:
 *
 * ```ts
 * const event = await verifier.verifyEvent(request);
 * if (event.kind === "accepted") {
 *   console.log(event.accepted.taskId);
 * }
 * ```
 *
 * The signing secret is shown only once, when the endpoint is created or its
 * secret is rotated. The secret is used as literal key bytes; do not
 * base64-decode it. Map `WebhookError.status` onto the response status: `400`
 * malformed, `401` bad signature, and `413` body too large.
 *
 * An endpoint configured with a stored credential is called with that credential
 * header instead of Corbie's signature. Those calls carry no `X-Corbie-*`
 * headers, so {@link Verifier} does not apply; authenticate the credential the
 * endpoint expects.
 *
 * @packageDocumentation
 */

export {
  InvalidSignatureError,
  PayloadTooLargeError,
  WebhookError,
  WebhookRequestError,
} from "./errors.js";
export type { WebhookStatus } from "./errors.js";
export type { NotificationEvent } from "../notify/event.js";
export { Verifier, decodeEvent, webhookHeaders } from "./verifier.js";
export type { VerifierOptions, VerifyOptions, WebhookRequestParts } from "./verifier.js";
