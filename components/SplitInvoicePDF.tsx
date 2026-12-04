import { Document, Image, Page, Text, View } from "@react-pdf/renderer";
import { styles } from "@/components/InvoicePDF";
import { QrBill } from "@/components/QrBill";
import { formatAmount, formatDate, formatDuration, getInvoiceDueDate } from "@/lib/invoice-format";
import { recipientAddressLines, toCHF, type SplitDocument, type SplitRecipient } from "@/lib/invoice-split";

type Props = {
  doc: SplitDocument;
  position: 1 | 2;
  invoiceNumber: string;
  recipient: SplitRecipient;
  logoSrc?: string;
};

const cols = {
  date: { width: 66 },
  duration: { width: 52 },
  text: { width: 196 },
  full: { width: 80, textAlign: "right" as const },
  share: { width: 86, textAlign: "right" as const },
};

/** Eine Teilrechnung. Vom anderen Empfaenger steht hier bewusst nichts. */
export function SplitInvoicePDF({ doc, position, invoiceNumber, recipient, logoSrc }: Props) {
  const share = doc.totals[position - 1];
  const dueDate = getInvoiceDueDate(doc.year, doc.month);
  const meta = [
    ["Rechnungsnr.:", invoiceNumber],
    ["Rechnungsdatum:", formatDate(new Date(doc.issuedAt))],
    ["Leistungszeitraum:", doc.periodLabel],
    ["Fällig am:", formatDate(dueDate)],
  ];
  const odd = doc.totalRappen % 2 !== 0;

  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <View style={styles.headerRow}>
          <View style={styles.headerLeft}>
            {logoSrc ? (
              // eslint-disable-next-line jsx-a11y/alt-text
              <Image src={logoSrc} style={styles.logo} />
            ) : null}
            <Text style={styles.brandTitle}>{doc.tutor.name}</Text>
            <Text style={styles.addressLine}>{doc.tutor.address}</Text>
            <Text style={styles.addressLine}>{doc.tutor.email}</Text>
            <Text style={styles.addressLine}>{doc.tutor.phone}</Text>
          </View>
          <View style={styles.headerRight}>
            <Text style={styles.heading}>Rechnung</Text>
            {meta.map(([label, value]) => (
              <View key={label} style={styles.metaRow}>
                <Text style={styles.metaLabel}>{label}</Text>
                <Text style={styles.metaValue}>{value}</Text>
              </View>
            ))}
          </View>
        </View>

        <View style={styles.recipientBlock}>
          <Text style={styles.recipientLabel}>Rechnung an</Text>
          <Text style={styles.recipientName}>{recipient.name}</Text>
          {recipientAddressLines(recipient).map((line) => (
            <Text key={line} style={styles.recipientDetail}>{line}</Text>
          ))}
          <Text style={[styles.recipientDetail, { marginTop: 5 }]}>Schüler: {doc.studentName}</Text>
        </View>

        <View style={styles.section}>
          <View style={styles.tableHeader}>
            <Text style={cols.date}>Datum</Text>
            <Text style={cols.duration}>Dauer</Text>
            <Text style={cols.text}>Leistung / Fach</Text>
            <Text style={cols.full}>Gesamt</Text>
            <Text style={cols.share}>Ihr Anteil</Text>
          </View>
          {doc.lines.map((line, i) => (
            <View key={i} wrap={false} style={[styles.tableRow, ...(i % 2 === 1 ? [styles.altRow] : [])]}>
              <Text style={cols.date}>{line.date ? formatDate(new Date(line.date)) : "—"}</Text>
              <Text style={cols.duration}>{line.durationMin ? formatDuration(line.durationMin) : "—"}</Text>
              <Text style={cols.text}>{line.text}</Text>
              <Text style={cols.full}>{formatAmount(toCHF(line.fullRappen))}</Text>
              <Text style={cols.share}>{formatAmount(toCHF(line.shares[position - 1]))}</Text>
            </View>
          ))}
          <View style={styles.totalsSection} wrap={false}>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Gesamtbetrag der Leistungen</Text>
              <Text style={styles.totalValue}>{formatAmount(toCHF(doc.totalRappen))}</Text>
            </View>
            <View style={styles.grandTotal}>
              <Text>Total Ihr Anteil (50 %)</Text>
              <Text>{formatAmount(toCHF(share))}</Text>
            </View>
          </View>
        </View>

        <View style={styles.footer} wrap={false}>
          <Text style={styles.footerLead}>
            Diese Rechnung umfasst Ihren Anteil von 50 % an den Leistungen im Zeitraum {doc.periodLabel}.
            {odd ? " Der Gesamtbetrag lässt sich nicht gleich teilen; die Anteile unterscheiden sich um 1 Rappen." : ""}
          </Text>
          <Text style={styles.footerLead}>
            Bitte begleichen Sie den Betrag bis spätestens {formatDate(dueDate)}. Alle Angaben für die
            Überweisung entnehmen Sie dem QR-Zahlteil auf der letzten Seite.
          </Text>
          <Text style={{ marginTop: 8, fontSize: 9.5 }}>Bei Fragen können Sie sich jederzeit an mich wenden.</Text>
          <Text style={{ marginTop: 3, fontSize: 9.5 }}>Vielen Dank für Ihr Vertrauen.</Text>
        </View>
      </Page>
      <Page size="A4">
        <Text style={{ fontSize: 10, padding: 40 }}>
          Zahlteil zur Rechnung {invoiceNumber}
        </Text>
        <QrBill rappen={share} debtor={recipient} message={`Rechnung ${invoiceNumber}`} />
      </Page>
    </Document>
  );
}
