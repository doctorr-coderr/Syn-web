import { describe, expect, it } from "vitest";
import { quote } from "../../src/server/fees";

// 40 cases. Expected values were worked out separately from quote() (exact integer
// arithmetic with fractions, round half up, and for "cover fees" the exact ceiling of
// (gift + platform + fixed) / (1 - card rate), as SDS 6.1 describes), then written here.
// Do not regenerate them by running quote(): the point is that a second method agrees.
// Note: in about half of the cover cases a charge 1 cent lower would also reach the gift
// (see the PR notes); this table follows the SDS formula.
//
// Schedule: platform 1.00%, card 2.9% + 30 cents. Platform fee is taken on the gift (OD-14).
import { CASES } from "../fixtures/fee-cases";

describe("fee quote: 40 hand-checked cases", () => {
  it("has exactly 40 cases", () => {
    expect(CASES).toHaveLength(40);
  });

  it.each(CASES)("gift %i cents, cover=%s", (gift, cover, charge, platform, processing, orgNets) => {
    expect(quote(gift, cover)).toEqual({ charge, platform, processing, orgNets });
  });
});

describe("fee quote: rules that always hold", () => {
  it("when the donor covers fees, the organisation nets the gift or at most one cent more", () => {
    for (const [gift, cover] of CASES) {
      if (!cover) continue;
      const diff = quote(gift, true).orgNets - gift;
      expect(diff).toBeGreaterThanOrEqual(0);
      expect(diff).toBeLessThanOrEqual(1);
    }
  });

  it("without cover, the donor is charged exactly the gift", () => {
    for (const [gift, cover] of CASES) {
      if (cover) continue;
      expect(quote(gift, false).charge).toBe(gift);
    }
  });

  it("charge, platform and processing always add up to the organisation's net", () => {
    for (const [gift, cover] of CASES) {
      const q = quote(gift, cover);
      expect(q.charge - q.platform - q.processing).toBe(q.orgNets);
    }
  });

  it("rejects amounts that are not positive whole cents", () => {
    expect(() => quote(0, false)).toThrow(RangeError);
    expect(() => quote(-5, true)).toThrow(RangeError);
    expect(() => quote(10.5, false)).toThrow(RangeError);
    expect(() => quote(Number.NaN, false)).toThrow(RangeError);
  });

  it("uses the schedule it is given", () => {
    const q = quote(10000, false, { platformBps: 0, cardBps: 220, cardFixed: 30 });
    expect(q).toEqual({ charge: 10000, platform: 0, processing: 250, orgNets: 9750 });
  });
});
