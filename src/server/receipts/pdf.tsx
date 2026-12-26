// The receipt as a PDF. It is drawn from the STORED content only, never from live data, so an old receipt
// always prints what it said when it was issued. One page, dark text on white: readable in black and white.
// Rendered on request and never stored.
import { Document, Page, renderToBuffer, StyleSheet, Text, View } from "@react-pdf/renderer";
import type { ReceiptContent } from "./receipts";
import { money, prettyDate, RECEIPT_TEXT } from "./text";

const NAVY = "#0d0b5b";
const styles = StyleSheet.create({
  page: { padding: 48, fontSize: 11, fontFamily: "Helvetica", color: "#111111" },
  brandBar: { height: 6, backgroundColor: NAVY, marginBottom: 24 },
  title: { fontSize: 22, fontFamily: "Helvetica-Bold", color: NAVY },
  number: { fontSize: 12, marginTop: 4 },
  tag: { fontSize: 10, marginTop: 4, fontFamily: "Helvetica-Oblique" },
  twoCols: { flexDirection: "row", marginTop: 28 },
  col: { flexGrow: 1, flexBasis: 0, paddingRight: 12 },
  heading: { fontSize: 9, fontFamily: "Helvetica-Bold", color: NAVY, textTransform: "uppercase", marginBottom: 4 },
  strong: { fontFamily: "Helvetica-Bold" },
  table: { marginTop: 28, borderTop: "1pt solid #111111" },
  row: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 7, borderBottom: "0.5pt solid #999999" },
  label: { color: "#333333" },
  statement: { marginTop: 28, fontFamily: "Helvetica-Oblique" },
  footer: { position: "absolute", bottom: 36, left: 48, right: 48, fontSize: 9, color: "#444444" },
});

function ReceiptDocument({ c }: { c: ReceiptContent }) {
  const rows: [string, string][] = [
    [RECEIPT_TEXT.rows.date, prettyDate(c.gift.date)],
    [RECEIPT_TEXT.rows.campaign, c.gift.campaignTitle ?? RECEIPT_TEXT.generalFund],
    [RECEIPT_TEXT.rows.method, c.gift.methodLabel],
    [RECEIPT_TEXT.rows.amount, money(c.gift.amountCents)],
  ];
  if (c.gift.totalPaidCents !== null) rows.push([RECEIPT_TEXT.rows.totalPaid, money(c.gift.totalPaidCents)]);

  return (
    <Document title={`${RECEIPT_TEXT.title} ${c.receiptNumber}`} author={c.organization.legalName}>
      <Page size="LETTER" style={styles.page}>
        <View style={styles.brandBar} />
        <Text style={styles.title}>{RECEIPT_TEXT.title}</Text>
        <Text style={styles.number}>{c.receiptNumber}</Text>
        {c.version > 1 && <Text style={styles.tag}>{RECEIPT_TEXT.correctedTag(c.version)}</Text>}

        <View style={styles.twoCols}>
          <View style={styles.col}>
            <Text style={styles.heading}>{RECEIPT_TEXT.organisationHeading}</Text>
            <Text style={styles.strong}>{c.organization.legalName}</Text>
            {c.organization.address ? <Text>{c.organization.address}</Text> : null}
            <Text>
              {RECEIPT_TEXT.taxIdLabel}: {c.organization.taxId}
            </Text>
          </View>
          <View style={styles.col}>
            <Text style={styles.heading}>{RECEIPT_TEXT.donorHeading}</Text>
            <Text style={styles.strong}>{c.donor.name}</Text>
            {c.donor.email ? <Text>{c.donor.email}</Text> : null}
          </View>
        </View>

        <View style={styles.table}>
          {rows.map(([label, value]) => (
            <View key={label} style={styles.row}>
              <Text style={styles.label}>{label}</Text>
              <Text style={styles.strong}>{value}</Text>
            </View>
          ))}
        </View>

        <Text style={styles.statement}>{c.statement}</Text>
        <Text style={styles.footer}>{RECEIPT_TEXT.issuedOn(prettyDate(c.issuedAt))}</Text>
      </Page>
    </Document>
  );
}

export async function renderReceiptPdf(content: ReceiptContent): Promise<Buffer> {
  return renderToBuffer(<ReceiptDocument c={content} />);
}
