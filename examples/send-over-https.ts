// @ts-nocheck -- reference example, not covered by the SDK typecheck.
import { readFile } from "node:fs/promises";

import { HttpClient, Message } from "@corbie-js/mail";

// Replace these with your submission listener credentials from the Corbie
// dashboard.
const CORBIE_HTTPS_URL = "https://smtp.corbie.mx";
const CORBIE_USERNAME = "crb_tx_ab12cd34ef56";
const CORBIE_SECRET = "your-submission-secret";

const RAW_MESSAGE_PATH = "message.eml";

// HTTPS submission supports a subset of SMTP: raw messages only, no
// per-recipient detail, and no DELIVERBY, REQUIRETLS, or DSN envelope options.
const client = new HttpClient({
  baseUrl: CORBIE_HTTPS_URL,
  username: CORBIE_USERNAME,
  secret: CORBIE_SECRET,
});

const result = await client.send(
  new Message()
    .from("Acme <noreply@acme.example>")
    .to("customer@example.com")
    .subject("Your receipt")
    .text("Thanks for your order."),
);
console.log("queued as", result.messageRef);

// Or stream an already serialized RFC 5322 message with an explicit envelope.
const rawMessage = await readFile(RAW_MESSAGE_PATH);
const rawResult = await client.sendRaw(
  { from: "bounce@acme.example", to: ["customer@example.com"] },
  rawMessage,
);
console.log("raw message queued as", rawResult.messageRef);

await client.close();
