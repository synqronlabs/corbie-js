// @ts-nocheck -- reference example, not covered by the SDK typecheck.
import { Client, Message } from "@corbie-js/mail";
import { react } from "@corbie-js/react";

// Replace these with your submission credentials from the Corbie dashboard.
const CORBIE_SMTP_HOST = "smtp.corbie.mx";
const CORBIE_USERNAME = "crb_tx_ab12cd34ef56";
const CORBIE_SECRET = "your-submission-secret";

function Welcome({ firstName }: { firstName: string }) {
  return (
    <div>
      <h1>Welcome, {firstName}!</h1>
      <p>Thanks for signing up. Reply to this email if you need anything.</p>
    </div>
  );
}

const client = new Client({
  host: CORBIE_SMTP_HOST,
  username: CORBIE_USERNAME,
  secret: CORBIE_SECRET,
});

// The renderer runs on the server inside send(), so async components work.
const result = await client.send(
  new Message()
    .from("Acme <noreply@acme.example>")
    .to("customer@example.com")
    .subject("Welcome")
    .render(react(), <Welcome firstName="Corbie" />),
);

console.log("queued as", result.messageRef);
await client.close();
