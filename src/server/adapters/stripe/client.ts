// One shared Stripe client, created on first use so that `npm run build` and the tests work
// without a Stripe key. TEST-MODE KEYS ONLY (FR-036): the key must start with sk_test_.
import Stripe from "stripe";

let client: Stripe | null = null;

export function getStripe(): Stripe {
  if (client) return client;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set (see .env.example)");
  if (!key.startsWith("sk_test_")) throw new Error("Only Stripe test keys are allowed in this project (FR-036)");
  client = new Stripe(key);
  return client;
}
