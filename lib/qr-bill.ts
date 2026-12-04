/**
 * Inhalt des Swiss-QR-Zahlteils fuer einen festen Betrag.
 *
 * Uebernimmt das bestehende Verfahren unveraendert: Konto und Adresse wie auf
 * public/qr-raiffeisen-payment-slip.jpg (aus dem QR-Code dort ausgelesen),
 * normale IBAN, Referenztyp NON. Neu sind nur Betrag, Zahler und die
 * Rechnungsnummer als Mitteilung. Wechselt das Konto, muessen Bild UND diese
 * Angaben geaendert werden.
 */
import type { SplitRecipient } from "./invoice-split";

export const CREDITOR: SplitRecipient & { iban: string } = {
  iban: "CH6880808006155254354",
  name: "Omid Shams",
  street: "Habüelstrasse",
  houseNo: "166",
  zip: "8704",
  town: "Herrliberg",
  country: "CH",
};

export const formatIban = (iban: string) => iban.replace(/(.{4})/g, "$1 ").trim();

/** "1 234.50" — Schreibweise des Zahlteils. */
export const formatQrAmount = (rappen: number) =>
  (rappen / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

export function buildQrPayload(input: { rappen: number; debtor: SplitRecipient; message: string }): string {
  const { rappen, debtor, message } = input;
  if (!Number.isSafeInteger(rappen) || rappen < 1 || rappen > 99999999999) {
    throw new Error("Betrag ausserhalb des QR-Zahlteils.");
  }
  const party = (p: SplitRecipient) => ["S", p.name, p.street, p.houseNo, p.zip, p.town, p.country];
  return [
    "SPC", "0200", "1",
    CREDITOR.iban, ...party(CREDITOR),
    "", "", "", "", "", "", "", // endgueltiger Zahlungsempfaenger: vom Standard leer verlangt
    (rappen / 100).toFixed(2), "CHF",
    ...party(debtor),
    "NON", "", message,
    "EPD",
  ].join("\r\n");
}
