// @ts-nocheck -- reference example, not covered by the SDK typecheck.
import { readFile } from "node:fs/promises";

import { Client } from "@corbie-js/mail/feedback";

// Replace these with your submission credentials from the Corbie dashboard.
const CORBIE_FEEDBACK_URL = "https://api.corbie.sh";
const CORBIE_USERNAME = "crb_tx_ab12cd34ef56";
const CORBIE_SECRET = "your-submission-secret";

// The exact raw bytes Corbie processed; a mismatch returns a 404.
const MESSAGE_PATH = "message.eml";

const feedback = new Client({
  baseUrl: CORBIE_FEEDBACK_URL,
  username: CORBIE_USERNAME,
  secret: CORBIE_SECRET,
});

const rawMessage = await readFile(MESSAGE_PATH);
const result = await feedback.learnSpam(rawMessage);
console.log("learned", result.disposition, "for listener", result.listenerId);

// RFC 8058 one-click unsubscribe does not use credentials:
// await feedback.unsubscribe(token);
