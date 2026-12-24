// The one place that picks the payment provider. Callers use getPaymentProvider(), never Stripe directly.
import { createCheckout, refund } from "../adapters/stripe/checkout";
import { getProcessingFee, parseWebhook } from "../adapters/stripe/webhooks";
import type { PaymentProvider } from "./provider";

export const stripeProvider: PaymentProvider = { createCheckout, parseWebhook, getProcessingFee, refund };

export function getPaymentProvider(): PaymentProvider {
  return stripeProvider;
}
export type { CheckoutInput, PaymentProvider, ProviderEvent } from "./provider";
