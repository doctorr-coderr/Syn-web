// The 40 hand-checked fee cases (Phase 1). Expected values were worked out separately from quote():
// do not regenerate them by running quote(). Shared by the fee tests and the checkout tests.
// Schedule: platform 1.00%, card 2.9% + 30 cents. Platform fee is taken on the gift (OD-14).
// Columns: gift, cover fees?, charge, platform, processing, org nets (all in cents)
export type FeeRow = [gift: number, cover: boolean, charge: number, platform: number, processing: number, orgNets: number];

export const CASES: FeeRow[] = [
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

