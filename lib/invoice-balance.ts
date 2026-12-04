/**
 * Zahlungsstand einer Rechnung zu einem Stichtag und die Zeilen des
 * Treuhaender-Exports. Reine Funktionen; Tage sind Kalendertage "YYYY-MM-DD"
 * (Europe/Zurich), Geld ganze Rappen.
 */

const zurichDayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Zurich",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export const zurichDay = (date: Date): string => zurichDayFmt.format(date);

/** Reine Datumsspalte (@db.Date) → "YYYY-MM-DD". */
export const dbDay = (date: Date): string => date.toISOString().slice(0, 10);

export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && dbDay(d) === value;
}

export type BalancePayment = {
  paidOn: string;
  rappen: number;
  method: string;
  reversedOn: string | null;
};

export type ExportInvoice = {
  invoiceNumber: string;
  settlementId: string;
  recipient: string;
  student: string;
  period: string;
  issuedOn: string;
  revision: number;
  /** Heutiger Rechnungsbetrag */
  rappen: number;
  /** Fruehere Betraege aus Neuausstellungen: bis ausschliesslich `until` galt `rappen`. */
  earlier: { until: string; rappen: number }[];
  voidedOn: string | null;
  voidReason: string;
  replacedBy: string;
  payments: BalancePayment[];
  /** Nur "als bezahlt markiert", ohne erfasste Zahlung (Altbestand, Einzelrechnung). */
  markedPaidOn: string | null;
};

export function amountAsOf(inv: ExportInvoice, asOf: string): number {
  const next = inv.earlier.filter((e) => e.until > asOf).sort((a, b) => a.until.localeCompare(b.until))[0];
  return next ? next.rappen : inv.rappen;
}

/** Alle Zahlungsbewegungen einer Rechnung; ein Zahlungsstorno ist eine Gegenbuchung. */
export function paymentEvents(inv: ExportInvoice): { day: string; rappen: number; method: string; kind: string }[] {
  if (inv.payments.length === 0) {
    return inv.markedPaidOn
      ? [{ day: inv.markedPaidOn, rappen: inv.rappen, method: "nicht erfasst", kind: "Status «bezahlt»" }]
      : [];
  }
  return inv.payments.flatMap((p) => [
    { day: p.paidOn, rappen: p.rappen, method: p.method, kind: "Zahlung" },
    ...(p.reversedOn ? [{ day: p.reversedOn, rappen: -p.rappen, method: p.method, kind: "Storno Zahlung" }] : []),
  ]);
}

export type Balance = {
  total: number;
  paid: number;
  open: number;
  status: "offen" | "teilbezahlt" | "bezahlt" | "storniert";
};

export function balanceAsOf(inv: ExportInvoice, asOf: string): Balance {
  const total = amountAsOf(inv, asOf);
  const paid = paymentEvents(inv)
    .filter((e) => e.day <= asOf)
    .reduce((a, e) => a + e.rappen, 0);
  if (inv.voidedOn && inv.voidedOn <= asOf) return { total, paid, open: 0, status: "storniert" };
  const open = total - paid;
  return { total, paid, open, status: open <= 0 ? "bezahlt" : paid > 0 ? "teilbezahlt" : "offen" };
}

const money = (rappen: number) => (rappen / 100).toFixed(2);

export function toCsv(rows: string[][]): string {
  const cell = (v: string) => {
    // Namen sind Freitext: eine Tabellenkalkulation darf sie nie als Formel lesen.
    const safe = /^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : v;
    return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return "﻿" + rows.map((r) => r.map(cell).join(";")).join("\r\n") + "\r\n";
}

/**
 * Die drei Listen fuer den Treuhaender. Zeitraum: 1.1. des Stichtagsjahres bis
 * Stichtag; Rechnungen aus frueheren Jahren erscheinen, solange sie zu Beginn
 * offen waren oder im Zeitraum etwas passiert ist. Die gemeinsame Abrechnung
 * hat keine eigene Zeile und zaehlt deshalb nirgends doppelt.
 */
export function buildExport(invoices: ExportInvoice[], asOf: string) {
  const from = `${asOf.slice(0, 4)}-01-01`;
  const before = `${Number(asOf.slice(0, 4)) - 1}-12-31`;
  const inRange = (day: string | null) => day !== null && day >= from && day <= asOf;

  const issued = invoices
    .filter((i) => i.issuedOn <= asOf)
    .sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber));
  const relevant = issued.filter(
    (i) =>
      i.issuedOn >= from ||
      balanceAsOf(i, before).open !== 0 ||
      inRange(i.voidedOn) ||
      i.earlier.some((e) => inRange(e.until)) ||
      paymentEvents(i).some((e) => inRange(e.day))
  );

  const rechnungen = [
    [
      "Rechnungsnummer", "Empfänger", "Schüler", "Leistungszeitraum", "Rechnungsdatum", "Betrag CHF",
      "Status per Stichtag", "Abrechnungs-ID", "Revision", "Storniert am", "Stornogrund",
      "Ersetzt durch Abrechnung", "Frühere Beträge",
    ],
    ...relevant.map((i) => {
      const b = balanceAsOf(i, asOf);
      const voided = i.voidedOn !== null && i.voidedOn <= asOf;
      return [
        i.invoiceNumber, i.recipient, i.student, i.period, i.issuedOn, money(b.total), b.status,
        i.settlementId, String(i.revision), voided ? i.voidedOn! : "", voided ? i.voidReason : "",
        voided ? i.replacedBy : "",
        i.earlier.filter((e) => e.until <= asOf).map((e) => `bis ${e.until}: ${money(e.rappen)}`).join(", "),
      ];
    }),
  ];

  const zahlungen = [
    ["Rechnungsnummer", "Zahlungsdatum", "Betrag CHF", "Zahlungsart", "Vorgang", "Abrechnungs-ID"],
    // Alle Rechnungen: eine Zahlung zaehlt an ihrem Tag, auch wenn die Rechnung erst spaeter ausgestellt wurde.
    ...invoices
      .flatMap((i) => paymentEvents(i).filter((e) => inRange(e.day)).map((e) => ({ i, e })))
      .sort((a, b) => a.e.day.localeCompare(b.e.day) || a.i.invoiceNumber.localeCompare(b.i.invoiceNumber))
      .map(({ i, e }) => [i.invoiceNumber, e.day, money(e.rappen), e.method, e.kind, i.settlementId]),
  ];

  const open = issued.map((i) => ({ i, b: balanceAsOf(i, asOf) })).filter(({ b }) => b.open !== 0);
  const offen = [
    ["Rechnungsnummer", "Empfänger", "Schüler", "Leistungszeitraum", "Betrag CHF", "Bezahlt bis Stichtag CHF", "Offen CHF", "Stichtag", "Abrechnungs-ID"],
    ...open.map(({ i, b }) => [
      i.invoiceNumber, i.recipient, i.student, i.period, money(b.total), money(b.paid), money(b.open), asOf, i.settlementId,
    ]),
  ];

  return { rechnungen, zahlungen, offen };
}
