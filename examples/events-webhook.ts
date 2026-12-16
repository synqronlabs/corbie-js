// @ts-nocheck -- reference example, not covered by the SDK typecheck.
import { WebhookError, Verifier, webhookHeaders } from "@corbie-js/mail/webhook";

// Replace with the signing secret of the endpoint your listener's webhook
// subscription delivers notification events to. The secret is shown once when
// the endpoint is created or its secret is rotated.
const CORBIE_ENDPOINT_SECRET = "whsec_your-signing-secret";

const verifier = new Verifier({ secret: CORBIE_ENDPOINT_SECRET });

export default {
  async fetch(request: Request) {
    try {
      // Verifies the signature and decodes the event from X-Corbie-Event and
      // the raw JSON body. The event type may be accepted, attempt, or fault.
      const event = await verifier.verifyEvent(request);
      const webhookId = request.headers.get(webhookHeaders.webhookId);
      console.log("delivery", webhookId);

      if (event.kind === "accepted") {
        console.log(
          "accepted",
          event.accepted.taskId,
          event.accepted.routingDecision.terminalAction,
        );
      } else if (event.kind === "attempt") {
        console.log("attempt", event.attempt.taskId, event.attempt.channel, event.attempt.status);
      } else {
        console.log("script fault", event.fault.fault.reason, event.fault.fault.message);
      }
    } catch (error) {
      // 400 malformed, 401 bad signature, 413 body too large.
      const status = error instanceof WebhookError ? error.status : 500;
      return new Response(null, { status });
    }

    // Any 2xx acknowledges the delivery; anything else is retried by Corbie.
    return new Response(null, { status: 204 });
  },
};
