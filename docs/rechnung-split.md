# 50/50-Aufteilung — Plan und Stand

## Bestand (geprüft)
- Einstieg: Rechnungen → Vorschau (`/invoice/[studentId]/[year]/[month]`), API `/api/invoice/generate`.
- Daten: `Session`, `Invoice` (bisher eindeutig je Schüler+Monat), `InvoiceSnapshot`, `InvoiceAuditLog`.
- Nummern: `allocateInvoiceNumber` (Zähler je Jahr) — wiederverwendet.
- PDF: `components/InvoicePDF.tsx`; Zahlteil = statisches Bild ohne Betrag, Referenztyp NON.
- Zahlungen: nur `paidAt`; keine Teilzahlungen, keine Zahlungsart.
- Storno: `voidInvoice`; Korrektur: `reissueInvoice` — wiederverwendet.
- Kein Treuhänder-Export, keine MWST, keine Rabatt-/Korrekturpositionen vorhanden.

## Änderungen
- Migration `20261204120000_invoice_split_payments`: `splitPart` (neuer Unique-Schlüssel), `splitId`,
  `replacedBySplitId`, `recipientJson`, `issuedAt`, Tabellen `InvoiceSplit`, `InvoicePayment`.
- Neu: `lib/invoice-split.ts`, `lib/invoice-balance.ts`, `lib/qr-bill.ts`, `components/QrBill.tsx`,
  `components/SplitInvoicePDF.tsx`.
- Offen (in dieser Reihenfolge): invoice-delivery (issuedAt), lib/invoice-split-service (Vorschau/Ausstellen/PDF),
  lib/invoice-payments, Routen `/api/invoice/split`, `/api/invoices/[id]/payments`, `/api/invoices/export`;
  Anpassungen generate, preview, ZIP, download, send, status, reissue, voidInvoice (Zahlungssperre), void-Route,
  stale, invoice.ts (splitPart 0, commit nur auf Normalrechnung), list, reminders, dashboard-aging,
  change-detection, pending-deletion, calendar-issues, prisma decimal-extender, UI; Tests; lokaler E2E-Lauf
  mit eigener Postgres-Instanz (`C:\Program Files\PostgreSQL\17`) und fiktiven Daten; Build.

## Stand 4.12. 22:05 — geprüft, lokal committet
Typcheck, 703 Tests, Lint, Build grün. Lokal mit Wegwerf-Datenbank und fiktiven Daten geprüft:
Adminablauf (headless), Doppelklick und 5 parallele Anfragen, ausgestellte Rechnung ersetzen,
Sperre bei Zahlung, PDF-Ausfall + Wiederholung, QR beider PDFs decodiert, Export über den Jahreswechsel.
Dabei behoben: QR-Erzeugung brach im Server-Build ab; Zeilenabstand im Empfangsschein; Zahlung vor
dem Rechnungsdatum fehlte in der Zahlungsliste; Typfehler in ensureSplitPdf.
Rabattpositionen nur per Unit-Test (das System kennt keine). QR nicht mit Bank-App/SIX-Validator geprüft.
Die Migrationskette lässt sich nicht auf leerer Datenbank abspielen (`DanceEarning`, schon vorher so);
getestet: Schema aus f12a3d4 + Altdaten + neue Migration → kein Unterschied zum Schema.

Offen: nicht gepusht, nicht deployt. Migration auf Produktion braucht Omids OK, vorher Export;
Migration und Deployment gehören zusammen (alter Code kennt den alten Unique-Schlüssel).

## Offene Entscheidungen (für den Bericht)
Teilzahlungen/Zahlungsart waren nicht vorhanden (neue Tabelle); «Gezahlt»-Altbestand erscheint im
Export als Zahlungsart «nicht erfasst», Datum = paidAt. Keine MWST, keine Rabattpositionen im System.
QR: Typ NON wie bisher, Zuordnung über Mitteilung «Rechnung <Nr>», keine automatische Bankzuordnung.
Überzahlungen werden abgelehnt. Kein automatischer Versand/Mail für Teilrechnungen; Teilrechnungen
werden nie einzeln neu ausgestellt (Neu aufteilen). WhatsApp-Block bei Aufteilung ausgeblendet.
Dateiname nutzt den vollen Schülernamen. Konto im QR kommt aus dem bestehenden Zahlteil-Bild, nicht aus
den Einstellungen. Kein Treuhänder-Export vorhanden gewesen (neu: 3 CSV im ZIP).

## Regeln
- Nie `.env`/`.env.local` in diesen Worktree kopieren. Migration nicht auf Produktion anwenden, nicht pushen.
- Keine Tests/Builds 20:50–21:50 und 22:55–23:55 (tutor24-Durchgänge, 4.12.).

## Standard je Schüler (7.12.)
- Tabelle `StudentSplitDefault` (Migration `20261207100000_student_split_default`, additiv; **vor dem Deployment** auf Prod anwenden, Export vorher).
- Gespeichert wird beim Klick auf «50/50 speichern» (`PATCH /api/invoice/split {enabled:true, recipients}`, stellt nichts aus) und beim erfolgreichen «Beide Rechnungen ausstellen» (selbe Transaktion). Haken setzen, Eingaben und Vorschau speichern nichts.
- Zurück zur Einzelrechnung: Haken entfernen → Dialog → «Auf Einzelrechnung umstellen» → `PATCH /api/invoice/split {studentId, enabled:false}`. Berührt keine Rechnung. Die Empfänger bleiben zum Vorausfüllen erhalten.
- Ohne gespeicherte Zeile: letzte gültige (ausgestellte, nicht stornierte) Abrechnung; war sie aufgeteilt → 50/50 mit deren Empfängern, sonst Einzelrechnung. Eine gespeicherte Zeile (auch «aus») hat immer Vorrang.
- Zurücksetzen auf «nie festgelegt»: `DELETE FROM "StudentSplitDefault" WHERE "studentId" = …`.
- Monats-ZIP: zwei Dateien je aufgeteiltem Schüler (`<Monat>-Luca_elternteil1.pdf`, `<Monat>-luca_elternteil2.pdf`); bei gleichem Dateinamen verschiedener Schüler (Lea/Léa) kommt die Schüler-ID davor.
- Monatsdownload («Monat als ZIP»): bei aktivem Standard und noch keiner Rechnung im Monat werden beide Teilrechnungen mit `issueSplit` ausgestellt (monatsgesperrt, idempotent) und ins ZIP gelegt. Liegt schon eine Einzelrechnung oder nur eine Teilrechnung vor, wird nichts ersetzt; der Beleg kommt ins ZIP, ein Hinweis steht im Kopf `X-Export-Hinweise` und erscheint als Meldung. Es wird nichts versendet.
