// POST /api/v1/webhooks/stripe   Syn's own Stripe account events (signature required, no login).
import { webhookHandler } from "@/server/payments/webhook-route";

export const POST = webhookHandler("platform");
