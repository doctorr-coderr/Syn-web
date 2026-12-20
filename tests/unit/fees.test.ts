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
// Columns: gift, cover fees?, charge, platform, processing, org nets (all in cents)
type Row = [gift: number, cover: boolean, charge: number, platform: number, processing: number, orgNets: number];

const CASES: Row[] = [
  [1, false, 1, 0, 30, -29], // a 1 cent gift loses money: the 30 cent fixed fee dominates
  [1, true, 32, 0, 31, 1],
  [50, false, 50, 1, 31, 18],
  [50, true, 84, 1, 32, 51],
  [99, false, 99, 1, 33, 65],
  [99, true, 134, 1, 34, 99],
  [100, false, 100, 1, 33, 66],
  [100, true, 135, 1, 34, 100],
  [101, false, 101, 1, 33, 67],
  [101, true, 136, 1, 34, 101],
  [500, false, 500, 5, 45, 450],
  [500, true, 551, 5, 46, 500],
  [999, false, 999, 10, 59, 930],
  [999, true, 1071, 10, 61, 1000],
  [1000, false, 1000, 10, 59, 931],
  [1000, true, 1072, 10, 61, 1001],
  [1500, false, 1500, 15, 74, 1411],
  [1500, true, 1592, 15, 76, 1501],
  [2500, false, 2500, 25, 103, 2372],
  [2500, true, 2632, 25, 106, 2501],
  [5000, false, 5000, 50, 175, 4775],
  [5000, true, 5232, 50, 182, 5000],
  [9999, false, 9999, 100, 320, 9579],
  [9999, true, 10432, 100, 333, 9999],
  [10000, false, 10000, 100, 320, 9580], // required: $100, no cover
  [10000, true, 10433, 100, 333, 10000], // required: $100, donor covers fees
  [10001, false, 10001, 100, 320, 9581],
  [10001, true, 10434, 100, 333, 10001],
  [25000, false, 25000, 250, 755, 23995],
  [25000, true, 26036, 250, 785, 25001],
  [50000, false, 50000, 500, 1480, 48020],
  [50000, true, 52040, 500, 1539, 50001],
  [100001, false, 100001, 1000, 2930, 96071], // $1,000.01
  [100001, true, 104049, 1000, 3047, 100002],
  [250000, false, 250000, 2500, 7280, 240220],
  [250000, true, 260073, 2500, 7572, 250001],
  [1000000, false, 1000000, 10000, 29030, 960970],
  [1000000, true, 1040196, 10000, 30196, 1000000],
  [10000000, false, 10000000, 100000, 290030, 9609970],
  [10000000, true, 10401679, 100000, 301679, 10000000],
];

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
