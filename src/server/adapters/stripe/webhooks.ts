// TRACK A (Webhooks) replaces the bodies of these functions. Contract: see src/server/payments/provider.ts.
import type { ProviderEvent } from "../../payments/provider";

export function parseWebhook(): ProviderEvent {
  throw new Error("parseWebhook is not built yet (Phase 4, Track A)");
}

export async function getProcessingFee(): Promise<number> {
  throw new Error("getProcessingFee is not built yet (Phase 4, Track A)");
}
