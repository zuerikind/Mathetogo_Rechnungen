import { describe, expect, it } from "vitest";
import { buildExport, toCsv, type ExportInvoice } from "./invoice-balance";
import { parseRecipients, splitLines, splitPdfFileName, splitPosition, splitRappen } from "./invoice-split";
import { buildQrPayload } from "./qr-bill";

const line = (fullRappen: number) => ({ date: null, durationMin: null, text: "x", fullRappen });

describe("50/50-Aufteilung", () => {
  it("CHF 356.00 → 178.00 / 178.00", () => {
    expect(splitLines([line(8900), line(8900), line(8900), line(8900)]).totals).toEqual([17800, 17800]);
  });
  it("CHF 177.99 → 89.00 / 88.99", () => {
    expect(splitLines([line(17799)]).totals).toEqual([8900, 8899]);
  });
  it("Rabatt und mehrere ungerade Positionen: Positionssummen = Rechnungstotal, Summe = Original", () => {
    const amounts = [8999, 8999, 4501, -1501, 3];
    const { lines, totals, totalRappen } = splitLines(amounts.map(line));
    expect(totalRappen).toBe(21001);
    expect(totals).toEqual([10501, 10500]);
    for (const l of lines) expect(l.shares[0] + l.shares[1]).toBe(l.fullRappen);
  });
  it("Elternteil 1 hat nie weniger und höchstens 1 Rappen mehr", () => {
    for (let n = 0; n < 2000; n++) {
      const amounts = Array.from({ length: 1 + (n % 7) }, (_, i) => ((n * 7919 + i * 104729) % 30011) - 5000);
      const total = amounts.reduce((a, v) => a + v, 0);
      const shares = splitRappen(amounts);
      const first = shares.reduce((a, s) => a + s[0], 0);
      const second = shares.reduce((a, s) => a + s[1], 0);
      expect(first + second).toBe(total);
      expect(first - second).toBe(Math.abs(total % 2));
    }
  });
  it("Dateinamen und Position", () => {
    expect(splitPdfFileName("Luca", 1)).toBe("Luca_elternteil1.pdf");
    expect(splitPdfFileName("Luca", 2)).toBe("luca_elternteil2.pdf");
    expect([1, 2, 3, 4].map(splitPosition)).toEqual([1, 2, 1, 2]);
  });
  it("Empfänger: Pflichtfelder und nicht zweimal derselbe", () => {
    const r = { name: "Anna Test", street: "Testweg", houseNo: "1", zip: "8000", town: "Zürich" };
    expect(() => parseRecipients([r, r])).toThrow(/identisch/);
    expect(() => parseRecipients([r, { ...r, name: "" }])).toThrow(/Name fehlt/);
    expect(parseRecipients([r, { ...r, name: "Ben Test" }])[1].country).toBe("CH");
  });
});

describe("QR-Zahlteil", () => {
  const debtor = { name: "Anna Test", street: "Testweg", houseNo: "1", zip: "8000", town: "Zürich", country: "CH" };
  const payload = buildQrPayload({ rappen: 8899, debtor, message: "Rechnung 2026-0002" }).split("\r\n");
  it("gleiches Konto und Verfahren wie der bestehende Zahlteil, mit Betrag", () => {
    expect(payload.slice(0, 11)).toEqual([
      "SPC", "0200", "1", "CH6880808006155254354", "S", "Omid Shams", "Habüelstrasse", "166", "8704", "Herrliberg", "CH",
    ]);
    expect(payload.slice(18, 20)).toEqual(["88.99", "CHF"]);
    expect(payload.slice(27)).toEqual(["NON", "", "Rechnung 2026-0002", "EPD"]);
  });
});

describe("Treuhänder-Export über den Jahreswechsel", () => {
  const invoice = (n: string, payments: ExportInvoice["payments"]): ExportInvoice => ({
    invoiceNumber: n, settlementId: "abr1", recipient: `Elternteil ${n}`, student: "Luca", period: "November 2026",
    issuedOn: "2026-12-01", revision: 1, rappen: 17800, earlier: [], voidedOn: null, voidReason: "",
    replacedBy: "", payments, markedPaidOn: null,
  });
  const data = [
    invoice("2026-0001", [{ paidOn: "2026-12-28", rappen: 17800, method: "bank", reversedOn: null }]),
    invoice("2026-0002", [{ paidOn: "2027-01-05", rappen: 17800, method: "twint", reversedOn: null }]),
  ];

  it("per 31.12.: 178 bezahlt, 178 offen — auch wenn später voll bezahlt", () => {
    const x = buildExport(data, "2026-12-31");
    expect(x.rechnungen.slice(1).map((r) => [r[0], r[5], r[6]])).toEqual([
      ["2026-0001", "178.00", "bezahlt"],
      ["2026-0002", "178.00", "offen"],
    ]);
    expect(x.zahlungen.slice(1).map((r) => r.slice(0, 4))).toEqual([["2026-0001", "2026-12-28", "178.00", "bank"]]);
    expect(x.offen.slice(1).map((r) => [r[0], r[5], r[6]])).toEqual([["2026-0002", "0.00", "178.00"]]);
  });
  it("per 5.1.: nichts mehr offen, Januar-Zahlung im neuen Jahr", () => {
    const x = buildExport(data, "2027-01-05");
    expect(x.offen).toHaveLength(1);
    expect(x.zahlungen.slice(1).map((r) => r[0])).toEqual(["2026-0002"]);
    expect(x.rechnungen.slice(1).map((r) => r[0])).toEqual(["2026-0002"]);
  });
  it("Zahlungsstorno, Neuausstellung und Storno wirken erst ab ihrem Datum", () => {
    const reversed = invoice("a", [{ paidOn: "2026-12-10", rappen: 17800, method: "bank", reversedOn: "2027-01-03" }]);
    const revised = { ...invoice("b", []), rappen: 10000, earlier: [{ until: "2027-01-02", rappen: 17800 }] };
    const voided = { ...invoice("c", []), voidedOn: "2027-01-04" };
    expect(buildExport([reversed, revised, voided], "2026-12-31").offen.slice(1).map((r) => r[6])).toEqual(["178.00", "178.00"]);
    expect(buildExport([reversed, revised, voided], "2027-01-31").offen.slice(1).map((r) => r[6])).toEqual(["178.00", "100.00"]);
  });
  it("Zahlung vor dem Rechnungsdatum fehlt nicht in der Zahlungsliste", () => {
    const early = { ...invoice("d", [{ paidOn: "2026-12-30", rappen: 17800, method: "bank", reversedOn: null }]), issuedOn: "2027-01-02" };
    expect(buildExport([early], "2026-12-31").zahlungen.slice(1).map((r) => r[1])).toEqual(["2026-12-30"]);
  });
  it("CSV entschärft Formeln, lässt negative Beträge stehen", () => {
    expect(toCsv([["=1+1", "-178.00", "a;b"]])).toBe("﻿'=1+1;-178.00;\"a;b\"\r\n");
  });
});
