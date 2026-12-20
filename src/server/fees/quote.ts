// The fee engine: one pure function (SDS D-07, section 6.1). All arithmetic is on integer cents.
// Web, API and tests all call this; the mobile app asks the API for a quote.

export type FeeSchedule = { platformBps: number; cardBps: number; cardFixed: number };

// 1.00% platform fee, 2.9% + 30 cents card processing.
export const DEFAULT_SCHEDULE: FeeSchedule = { platformBps: 100, cardBps: 290, cardFixed: 30 };

export type Quote = {
  charge: number; // what the donor pays, in cents
  platform: number; // Syn's 1% fee, in cents
  processing: number; // estimated card processing fee, in cents
  orgNets: number; // what the organisation receives, in cents
};

export function quote(
  giftCents: number,
  coverFees: boolean,
  s: FeeSchedule = DEFAULT_SCHEDULE,
): Quote {
  if (!Number.isSafeInteger(giftCents) || giftCents <= 0) {
    throw new RangeError("giftCents must be a positive integer number of cents");
  }

  // OD-14 (open): the 1% is taken on the gift amount, not on the grossed-up total.
  // If it is decided the other way, only this line changes.
  const platform = Math.round((giftCents * s.platformBps) / 10000);

  if (!coverFees) {
    const processing = Math.round((giftCents * s.cardBps) / 10000) + s.cardFixed;
    return { charge: giftCents, platform, processing, orgNets: giftCents - platform - processing };
  }

  // Gross up so the organisation still receives the whole gift.
  const num = (giftCents + platform + s.cardFixed) * 10000;
  const den = 10000 - s.cardBps;
  const charge = Math.floor((num + den - 1) / den); // integer ceiling
  const processing = Math.round((charge * s.cardBps) / 10000) + s.cardFixed;
  return { charge, platform, processing, orgNets: charge - platform - processing };
}
