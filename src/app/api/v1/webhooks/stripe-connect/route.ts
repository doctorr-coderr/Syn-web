// POST /api/v1/webhooks/stripe-connect   events from organisations' connected accounts (signature required, no login).
// Payments, failures, expiries, refunds and account.updated all arrive here (direct charges, SDS D-04).
import { webhookHandler } from "@/server/payments/webhook-route";

export const POST = webhookHandler("connect");
