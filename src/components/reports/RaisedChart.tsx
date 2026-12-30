// "Raised over time" as a plain SVG bar chart: no chart library. It scales to the width of the screen (viewBox),
// uses the Syn colours, and has a text alternative (title and description) plus a table of the numbers.
import type { Granularity } from "@/server/reports/dates";
import type { SeriesPoint } from "@/server/reports/queries";
import { formatCents } from "@/lib/money";
import { axisMoney, formatDay, formatMonth, formatShortDay, niceMaxCents, plural } from "./format";

const W = 480;
const H = 240;
const PAD = { left: 52, right: 8, top: 12, bottom: 30 };
const NAVY = "#0D0B5B";
const BAR = "#606FFF";
const SOFT = "#DFE2FF";

export default function RaisedChart({ series, granularity }: { series: SeriesPoint[]; granularity: Granularity }) {
  const label = (d: string) => (granularity === "day" ? formatShortDay(d) : formatMonth(d));
  const longLabel = (d: string) => (granularity === "day" ? formatDay(d) : formatMonth(d));
  const unit = granularity === "day" ? "day" : "month";

  const total = series.reduce((n, p) => n + p.raisedCents, 0);
  const best = series.reduce<SeriesPoint | null>((b, p) => (p.raisedCents > (b?.raisedCents ?? 0) ? p : b), null);
  const withGifts = series.filter((p) => p.giftCount > 0);

  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const niceMax = niceMaxCents(Math.max(0, ...series.map((p) => p.raisedCents)));
  const slot = series.length > 0 ? plotW / series.length : plotW;
  const barW = Math.max(1.5, slot * 0.72);
  const yOf = (cents: number) => PAD.top + plotH - (cents / niceMax) * plotH;

  const ticks = [0, niceMax / 2, niceMax];
  const xLabels =
    series.length === 0
      ? []
      : [
          { i: 0, anchor: "start" as const },
          ...(series.length > 2 ? [{ i: Math.floor((series.length - 1) / 2), anchor: "middle" as const }] : []),
          ...(series.length > 1 ? [{ i: series.length - 1, anchor: "end" as const }] : []),
        ];

  const first = series[0];
  const last = series[series.length - 1];
  const summary = !first
    ? "No gifts to show."
    : total === 0
      ? `No gifts from ${longLabel(first.date)} to ${longLabel(last.date)}.`
      : `From ${longLabel(first.date)} to ${longLabel(last.date)}, ${formatCents(total)} was raised. The best ${unit} was ${longLabel(best!.date)} with ${formatCents(best!.raisedCents)}.`;

  return (
    <figure className="flex flex-col gap-3">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-labelledby="raised-chart-title raised-chart-desc"
        className="h-auto w-full max-w-3xl"
      >
        <title id="raised-chart-title">{`Money raised per ${unit}`}</title>
        <desc id="raised-chart-desc">{summary}</desc>

        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={yOf(t)} y2={yOf(t)} stroke={SOFT} strokeWidth={t === 0 ? 2 : 1} />
            <text x={PAD.left - 6} y={yOf(t) + 4} textAnchor="end" fontSize={13} fill={NAVY}>
              {axisMoney(t)}
            </text>
          </g>
        ))}

        {series.map((p, i) =>
          p.raisedCents > 0 ? (
            <rect
              key={p.date}
              x={PAD.left + i * slot + (slot - barW) / 2}
              y={yOf(p.raisedCents)}
              width={barW}
              height={PAD.top + plotH - yOf(p.raisedCents)}
              fill={BAR}
            >
              <title>{`${longLabel(p.date)}: ${formatCents(p.raisedCents)} (${plural(p.giftCount, "gift")})`}</title>
            </rect>
          ) : null,
        )}

        {xLabels.map(({ i, anchor }) => (
          <text key={i} x={anchor === "start" ? PAD.left : anchor === "end" ? W - PAD.right : PAD.left + i * slot + slot / 2} y={H - 8} textAnchor={anchor} fontSize={13} fill={NAVY}>
            {label(series[i].date)}
          </text>
        ))}
      </svg>

      <figcaption className="text-sm text-gray-600">{summary}</figcaption>

      <details className="text-sm">
        <summary className="cursor-pointer font-medium text-brand">Show the numbers</summary>
        {withGifts.length === 0 ? (
          <p className="mt-2 text-gray-500">No gifts in this period.</p>
        ) : (
          <div className="mt-2 max-h-64 overflow-auto">
            <table className="w-full max-w-md text-left">
              <caption className="sr-only">{`Money raised per ${unit}, only the ${unit}s with gifts`}</caption>
              <thead>
                <tr className="border-b border-lavender text-navy">
                  <th scope="col" className="py-1 pr-4 font-semibold">{granularity === "day" ? "Day" : "Month"}</th>
                  <th scope="col" className="py-1 pr-4 text-right font-semibold">Gifts</th>
                  <th scope="col" className="py-1 text-right font-semibold">Raised</th>
                </tr>
              </thead>
              <tbody>
                {withGifts.map((p) => (
                  <tr key={p.date} className="border-b border-lavender/60">
                    <th scope="row" className="py-1 pr-4 font-normal">{longLabel(p.date)}</th>
                    <td className="py-1 pr-4 text-right">{p.giftCount}</td>
                    <td className="py-1 text-right">{formatCents(p.raisedCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </figure>
  );
}
