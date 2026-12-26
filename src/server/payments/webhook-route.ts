// Shared by both webhook routes. They differ only in which signing secret is used.
import { withErrorHandling } from "../http/handler";
import { getPaymentProvider } from "./index";
import { processProviderEvent } from "./webhooks";

/**
 * 200 handled or duplicate. 400 bad or missing signature (nothing is changed). 500 processing failed (Stripe retries).
 * No login here: Stripe is not a user. The signature is the proof.
 */
export const webhookHandler = (source: "platform" | "connect") =>
  withErrorHandling(async (req) => {
    // The signature covers the exact bytes Stripe sent, so read the raw text. Never req.json().
    const rawBody = await req.text();
    const event = getPaymentProvider().parseWebhook(rawBody, req.headers.get("stripe-signature"), source);
    const result = await processProviderEvent(event);
    return Response.json({ received: true, result });
  });
