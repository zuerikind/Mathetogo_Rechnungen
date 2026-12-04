/**
 * 50/50-Aufteilung einer Monatsabrechnung auf zwei Rechnungsempfaenger — reine
 * Rechen- und Formfunktionen. Geld ausschliesslich in ganzen Rappen.
 */
import type { InvoiceSnapshotPayload } from "./invoice-snapshot-shape";
import type { TutorProfileData } from "./tutor-profile";

export const toRappen = (chf: number): number => Math.round(chf * 100);
export const toCHF = (rappen: number): number => rappen / 100;

export type SplitRecipient = {
  name: string;
  street: string;
  houseNo: string;
  zip: string;
  town: string;
  /** ISO-3166, zwei Buchstaben */
  country: string;
};

export type SplitLine = {
  /** ISO-Zeitpunkt der Lektion; null = Abo oder sonstige Position */
  date: string | null;
  durationMin: number | null;
  text: string;
  fullRappen: number;
  /** [Elternteil 1, Elternteil 2] */
  shares: [number, number];
};

/** Alles, woraus beide PDFs entstehen — beim Ausstellen eingefroren. */
export type SplitDocument = {
  studentName: string;
  year: number;
  month: number;
  periodLabel: string;
  issuedAt: string;
  totalRappen: number;
  totals: [number, number];
  lines: SplitLine[];
  tutor: TutorProfileData;
  /** Ungeteilter Stand — dagegen vergleicht die Abweichungserkennung. */
  original: InvoiceSnapshotPayload;
};

/**
 * Teilt jede Position so, dass die Anteile je Rechnung genau deren Total ergeben.
 * Bei Positionen mit ungeradem Rappen bekommt abwechselnd Elternteil 1 und 2 den
 * Rappen, beginnend bei 1: dadurch erhaelt Elternteil 1 im Total hoechstens und
 * bei ungeradem Gesamtbetrag genau einen Rappen mehr. Gilt auch fuer negative
 * Positionen (Rabatt, Korrektur).
 */
export function splitRappen(amounts: readonly number[]): [number, number][] {
  let odd = 0;
  return amounts.map((full) => {
    if (!Number.isSafeInteger(full)) throw new Error("Betrag ist nicht in ganzen Rappen.");
    const low = Math.floor(full / 2);
    if (full - 2 * low === 0) return [low, low];
    const first = odd++ % 2 === 0 ? low + 1 : low;
    return [first, full - first];
  });
}

export function splitLines(lines: Omit<SplitLine, "shares">[]): {
  lines: SplitLine[];
  totalRappen: number;
  totals: [number, number];
} {
  const shares = splitRappen(lines.map((l) => l.fullRappen));
  return {
    lines: lines.map((l, i) => ({ ...l, shares: shares[i] })),
    totalRappen: lines.reduce((a, l) => a + l.fullRappen, 0),
    totals: [shares.reduce((a, s) => a + s[0], 0), shares.reduce((a, s) => a + s[1], 0)],
  };
}

/** Elternteil 1 oder 2 aus der fortlaufenden Teilnummer (1,2 / 3,4 / ...). */
export function splitPosition(splitPart: number): 1 | 2 {
  return splitPart % 2 === 1 ? 1 : 2;
}

/** «Luca_elternteil1.pdf» und «luca_elternteil2.pdf» — die Schreibweise ist so vorgegeben. */
export function splitPdfFileName(studentName: string, position: 1 | 2): string {
  const slug =
    studentName
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_|_$/g, "") || "Rechnung";
  return `${position === 1 ? slug : slug.toLowerCase()}_elternteil${position}.pdf`;
}

/** Prueft und saeubert eine Empfaengerangabe; Laengen nach Swiss-QR-Standard. */
export function parseRecipient(input: unknown, label: string): SplitRecipient {
  const raw = (input ?? {}) as Record<string, unknown>;
  const field = (key: string, title: string, max: number, required: boolean): string => {
    const value = String(raw[key] ?? "").replace(/\s+/g, " ").trim();
    if (required && !value) throw new Error(`${label}: ${title} fehlt.`);
    if (value.length > max) throw new Error(`${label}: ${title} ist länger als ${max} Zeichen.`);
    // Zeichensatz des QR-Zahlteils: lateinische Schrift.
    if (!/^[ -~ -ſ]*$/.test(value)) {
      throw new Error(`${label}: ${title} enthält Zeichen, die der QR-Zahlteil nicht zulässt.`);
    }
    return value;
  };
  const country = (field("country", "Land", 2, false) || "CH").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) throw new Error(`${label}: Land als zwei Buchstaben angeben (z. B. CH).`);
  return {
    name: field("name", "Name", 70, true),
    street: field("street", "Strasse", 70, true),
    houseNo: field("houseNo", "Hausnummer", 16, false),
    zip: field("zip", "PLZ", 16, true),
    town: field("town", "Ort", 35, true),
    country,
  };
}

export function parseRecipients(input: unknown): [SplitRecipient, SplitRecipient] {
  if (!Array.isArray(input) || input.length !== 2) throw new Error("Es braucht genau zwei Rechnungsempfänger.");
  const a = parseRecipient(input[0], "Elternteil 1");
  const b = parseRecipient(input[1], "Elternteil 2");
  if (recipientKey(a) === recipientKey(b)) throw new Error("Die beiden Empfänger sind identisch.");
  return [a, b];
}

export function recipientKey(r: SplitRecipient): string {
  return [r.name, r.street, r.houseNo, r.zip, r.town, r.country].join("|").toLowerCase();
}

export function recipientAddressLines(r: SplitRecipient): string[] {
  return [
    [r.street, r.houseNo].filter(Boolean).join(" "),
    `${r.country === "CH" ? "" : `${r.country}-`}${r.zip} ${r.town}`,
  ];
}
