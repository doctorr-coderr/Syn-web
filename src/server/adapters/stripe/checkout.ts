// TRACK B (Checkout) replaces the body of this function. Contract: see src/server/payments/provider.ts.
export async function createCheckout(): Promise<{ url: string; providerRef: string }> {
  throw new Error("createCheckout is not built yet (Phase 4, Track B)");
}

export async function refund(): Promise<void> {
  throw new Error("refund is built in Phase 7");
}
