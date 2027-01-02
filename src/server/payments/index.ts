// The one place that picks the payment provider. Callers use getPaymentProvider(), never Stripe directly.
import { cancelSubscription, createCheckout, refund } from "../adapters/stripe/checkout";
import { getProcessingFee, getRecurringPaymentInfo, parseWebhook } from "../adapters/stripe/webhooks";
import type { PaymentProvider } from "./provider";

export const stripeProvider: PaymentProvider = { createCheckout, parseWebhook, getProcessingFee, getRecurringPaymentInfo, refund, cancelSubscription };

export function getPaymentProvider(): PaymentProvider {
  return stripeProvider;
}
export type { CheckoutInput, PaymentProvider, ProviderEvent, RecurringPaymentInfo, RefundInput } from "./provider";
