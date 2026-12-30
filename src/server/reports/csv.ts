// Report CSV files. ONLY toCsv and centsToDollars from the shared helper are used, so quoting, the byte-order mark
// and the spreadsheet-formula protection are always applied (a donor named "=cmd|..." is written with a leading apostrophe).
import { centsToDollars, toCsv } from "../csv/format";
import type { CampaignReportRow, DonorReportRow, GiftReportRow } from "./queries";

export const giftsCsv = (rows: GiftReportRow[]) =>
  toCsv(
    ["Date", "Donor", "Campaign", "Source", "Method", "Amount", "Fees", "Net"],
    rows.map((r) => [r.date, r.donorName, r.campaignTitle, r.source, r.method, centsToDollars(r.amountCents), centsToDollars(r.feesCents), centsToDollars(r.netCents)]),
  );

/** Contains emails and phone numbers: only people with donor.export may download it. */
export const donorsCsv = (rows: DonorReportRow[]) =>
  toCsv(
    ["Name", "Email", "Phone", "Tags", "Total given", "Gifts", "First gift", "Last gift"],
    rows.map((r) => [r.name, r.email, r.phone, r.tags.join("; "), centsToDollars(r.totalCents), r.giftCount, r.firstGiftDate, r.lastGiftDate]),
  );

export const campaignsCsv = (rows: CampaignReportRow[]) =>
  toCsv(
    ["Campaign", "Status", "Goal", "Raised", "Percent of goal", "Gifts"],
    rows.map((r) => [r.title, r.status, centsToDollars(r.goalCents), centsToDollars(r.raisedCents), r.percent, r.giftCount]),
  );
