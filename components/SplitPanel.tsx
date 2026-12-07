"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { downloadInvoicePdf } from "@/lib/download-invoice-pdf";
import { formatAmount, formatDate } from "@/lib/invoice-format";
import { recipientAddressLines, splitPdfFileName, toCHF, type SplitLine, type SplitRecipient } from "@/lib/invoice-split";

type Part = {
  id: string; invoiceNumber: string; totalCHF: number; paidCHF: number; position: 1 | 2 | null;
  recipient: SplitRecipient | null; voidedAt: string | null; settlementTotalCHF: number | null; delivered: boolean;
};
type Preview = {
  studentName: string; periodLabel: string; totalRappen: number; totals: [number, number]; lines: SplitLine[];
  invoices: Part[]; knownRecipients: SplitRecipient[]; needsReason: boolean; blocked: string | null;
  splitDefault: { enabled: boolean; source: "saved" | "last-invoice" | "none"; recipients: [SplitRecipient, SplitRecipient] | null };
};

const empty: SplitRecipient = { name: "", street: "", houseNo: "", zip: "", town: "", country: "CH" };
const fields: [keyof SplitRecipient, string, string][] = [
  ["name", "Name", "col-span-4"], ["street", "Strasse", "col-span-3"], ["houseNo", "Nr.", "col-span-1"],
  ["zip", "PLZ", "col-span-1"], ["town", "Ort", "col-span-2"], ["country", "Land", "col-span-1"],
];
const input = "w-full min-w-0 rounded-lg border border-gray-200 bg-gray-50 px-2 py-1.5 text-sm outline-none focus:border-[#4A7FC1]";
const button = "rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-gray-700 transition hover:border-[#4A7FC1] hover:text-[#4A7FC1] disabled:opacity-40";
const primary = "rounded-xl bg-[#4A7FC1] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";

export function SplitPanel({
  studentId, year, month, onActive,
}: { studentId: string; year: number; month: number; onActive: (active: boolean) => void }) {
  const [data, setData] = useState<Preview | null>(null);
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState(false);
  const [recipients, setRecipients] = useState<[SplitRecipient, SplitRecipient]>([empty, empty]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [confirmOff, setConfirmOff] = useState(false);

  const load = useCallback(async (initial = false) => {
    const res = await fetch(`/api/invoice/split?studentId=${encodeURIComponent(studentId)}&year=${year}&month=${month}`);
    const body = (await res.json()) as Preview & { error?: string };
    if (!res.ok) { setMessage(body.error ?? "Vorschau fehlgeschlagen."); return; }
    setData(body);
    if (initial) {
      // Standard des Schülers: Haken gesetzt und Empfänger vorausgefüllt, solange für den Monat nichts ausgestellt ist.
      // Nichts davon wird gespeichert; gespeichert wird erst mit erfolgreichem Ausstellen.
      setRecipients(body.splitDefault.recipients ?? [empty, empty]);
      setOpen(body.splitDefault.enabled && !body.invoices.some((i) => !i.voidedAt && i.delivered));
    }
  }, [studentId, year, month]);

  useEffect(() => {
    setData(null); setOpen(false); setReview(false); setMessage(""); setReason(""); setConfirmOff(false);
    void load(true);
  }, [load]);

  const splitMode = Boolean(data && (open || data.invoices.some((i) => i.position && !i.voidedAt)));
  useEffect(() => { onActive(splitMode); }, [splitMode, onActive]);

  if (!data) return message ? <p className="text-xs text-red-700">{message}</p> : null;
  const parts = data.invoices.filter((i) => i.position && !i.voidedAt).sort((a, b) => a.position! - b.position!);
  const replaced = data.invoices.filter((i) => i.voidedAt);

  const setField = (index: 0 | 1, key: keyof SplitRecipient, value: string) =>
    setRecipients((old) => {
      const next: [SplitRecipient, SplitRecipient] = [old[0], old[1]];
      next[index] = { ...next[index], [key]: value };
      return next;
    });

  const complete = recipients.every((r) => r.name.trim() && r.street.trim() && r.zip.trim() && r.town.trim());

  const saveDefault = async () => {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/invoice/split", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId, enabled: true, recipients }),
      });
      const body = await res.json();
      if (!res.ok) { setMessage(body.error ?? "Speichern fehlgeschlagen."); return; }
      setData({ ...data, splitDefault: body.splitDefault });
      setMessage("50/50 und beide Adressen gespeichert. Es wurde noch keine Rechnung ausgestellt; der Monatsdownload stellt sie bei Bedarf aus.");
    } catch {
      setMessage("Keine Antwort. Es wurde nichts gespeichert.");
    } finally {
      setBusy(false);
    }
  };

  const switchToSingle = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/invoice/split", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId, enabled: false }),
      });
      const body = await res.json();
      if (!res.ok) { setMessage(body.error ?? "Umstellen fehlgeschlagen. Die 50/50-Aufteilung bleibt aktiv."); return; }
      // Erst jetzt, nach erfolgreichem Speichern, gilt die Einzelrechnung.
      setData({ ...data, splitDefault: body.splitDefault });
      setOpen(false);
      setReview(false);
      setConfirmOff(false);
      setMessage("Einzelrechnung ist wieder der Standard. Ausgestellte Rechnungen blieben unverändert.");
    } catch {
      setMessage("Keine Antwort. Die 50/50-Aufteilung bleibt aktiv.");
    } finally {
      setBusy(false);
    }
  };

  const startReview = async () => { setMessage(""); await load(); setReview(true); };

  const issue = async () => {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/invoice/split", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId, year, month, recipients, reason, expectedTotalRappen: data.totalRappen }),
      });
      const body = await res.json();
      if (!res.ok) { setMessage(body.error ?? "Ausstellen fehlgeschlagen."); await load(); return; }
      setOpen(false);
      setReview(false);
      setMessage(
        body.pdfPending?.length
          ? "Beide Rechnungen sind ausgestellt. Ein PDF fehlt noch — der Download erzeugt es."
          : body.created ? "Beide Rechnungen ausgestellt. Es wurde nichts versendet." : "Diese Aufteilung bestand bereits."
      );
      await load();
    } catch {
      setMessage("Keine Antwort. Erneut auf «Ausstellen» klicken ist gefahrlos.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl border border-blue-100 bg-white p-4 shadow-sm">
      <p className="mb-2 text-[10px] font-semibold uppercase tracking-widest text-gray-400">Aufteilung</p>

      {parts.length > 0 && (
        <div className="space-y-2 text-sm">
          <p className="text-gray-600">Abrechnung {formatAmount(parts[0].settlementTotalCHF ?? 0)}, aufgeteilt auf zwei Rechnungen:</p>
          {parts.map((p) => (
            <div key={p.id} className="rounded-xl bg-gray-50 p-3">
              <p className="font-semibold text-gray-900">{p.invoiceNumber} · {formatAmount(p.totalCHF)}</p>
              <p className="text-xs text-gray-600">{p.recipient?.name} · bezahlt {formatAmount(p.paidCHF)} · offen {formatAmount(p.totalCHF - p.paidCHF)}</p>
              <button
                type="button"
                className={`${button} mt-2`}
                onClick={() => void downloadInvoicePdf(p.id).then((e) => setMessage(e ?? ""))}
              >
                Download {splitPdfFileName(data.studentName, p.position!)}
              </button>
            </div>
          ))}
        </div>
      )}
      {replaced.length > 0 && (
        <p className="mt-2 text-xs text-gray-500">Storniert: {replaced.map((r) => `${r.invoiceNumber} (${formatAmount(r.totalCHF)})`).join(", ")}</p>
      )}

      <label className="mt-2 flex items-center gap-2 text-sm text-gray-700">
        <input
          type="checkbox"
          checked={open}
          onChange={(e) => {
            setMessage("");
            // Haken entfernen bei gültigem 50/50-Standard: erst nach Bestätigung, der Haken bleibt bis dahin gesetzt.
            if (!e.target.checked && data.splitDefault.enabled && parts.length === 0) { setConfirmOff(true); return; }
            setOpen(e.target.checked);
            setReview(false);
            if (e.target.checked && parts.length === 2) setRecipients([parts[0].recipient!, parts[1].recipient!]);
          }}
        />
        {parts.length > 0 ? "Neu aufteilen (Korrektur)" : "Auf zwei Rechnungen aufteilen (50/50)"}
      </label>
      {open && parts.length === 0 && data.splitDefault.enabled && (
        <p className="mt-1 text-xs text-gray-500">50/50 ist für {data.studentName || "diesen Schüler"} als Standard gespeichert.</p>
      )}

      {confirmOff && createPortal(
        // Portal: die Glas-Karten (backdrop-filter) würden ein fixed-Element sonst in die Karte einsperren.
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="presentation">
          <div role="alertdialog" aria-modal="true" aria-labelledby="split-off-title" className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl">
            <p id="split-off-title" className="text-sm font-semibold text-gray-900">
              Möchtest du die 50/50-Aufteilung für {data.studentName || "diesen Schüler"} deaktivieren?
            </p>
            <p className="mt-2 text-sm text-gray-600">
              Künftige Abrechnungen werden wieder als Einzelrechnung erstellt. Bereits ausgestellte Rechnungen bleiben unverändert.
            </p>
            {message && <p className="mt-2 text-xs text-red-700">{message}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className={button} disabled={busy} onClick={() => { setConfirmOff(false); setMessage(""); }}>Abbrechen</button>
              <button type="button" className={primary} disabled={busy} onClick={() => void switchToSingle()}>
                {busy ? "Speichere …" : "Auf Einzelrechnung umstellen"}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {open && data.blocked && <p className="mt-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">{data.blocked}</p>}

      {open && !review && (
        <div className="mt-3 space-y-3">
          {([0, 1] as const).map((i) => (
            <fieldset key={i} className="space-y-1">
              <legend className="text-xs font-semibold text-gray-700">Elternteil {i + 1}</legend>
              {data.knownRecipients.length > 0 && (
                <select
                  className={input}
                  value=""
                  onChange={(e) => { const r = data.knownRecipients[Number(e.target.value)]; if (r) setRecipients((o) => (i === 0 ? [r, o[1]] : [o[0], r])); }}
                >
                  <option value="">Früheren Empfänger wählen …</option>
                  {data.knownRecipients.map((r, n) => <option key={n} value={n}>{r.name}, {r.town}</option>)}
                </select>
              )}
              <div className="grid grid-cols-4 gap-1">
                {fields.map(([key, label, span]) => (
                  <input key={key} aria-label={`Elternteil ${i + 1} ${label}`} placeholder={label} className={`${input} ${span}`}
                    value={recipients[i][key]} onChange={(e) => setField(i, key, e.target.value)} />
                ))}
              </div>
            </fieldset>
          ))}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={!complete || busy} onClick={() => void saveDefault()}>50/50 speichern</button>
            <button type="button" className={primary} disabled={!complete || busy || Boolean(data.blocked)} onClick={() => void startReview()}>Vorschau</button>
          </div>
        </div>
      )}

      {open && !data.blocked && review && (
        <div className="mt-3 space-y-2 rounded-xl border border-blue-100 p-3 text-sm">
          <p className="text-gray-600">{data.studentName} · {data.periodLabel}</p>
          <p className="font-semibold text-gray-900">Gesamtbetrag {formatAmount(toCHF(data.totalRappen))}</p>
          {([0, 1] as const).map((i) => (
            <div key={i} className="flex justify-between gap-3 border-t border-gray-100 pt-2">
              <span>
                <span className="font-medium">Elternteil {i + 1}: {recipients[i].name}</span>
                <span className="block text-xs text-gray-500">{recipientAddressLines(recipients[i]).join(", ")}</span>
              </span>
              <span className="whitespace-nowrap font-semibold">{formatAmount(toCHF(data.totals[i]))}</span>
            </div>
          ))}
          <p className="text-xs text-gray-500">
            {data.totalRappen % 2 ? "Rundung: der zusätzliche Rappen geht an Elternteil 1." : "Rundung: geht ohne Rest auf."}
          </p>
          <details className="text-xs text-gray-600">
            <summary>Positionen ({data.lines.length})</summary>
            {data.lines.map((l, n) => (
              <p key={n}>
                {l.date ? formatDate(new Date(l.date)) : "—"} {l.text}: {formatAmount(toCHF(l.fullRappen))} →{" "}
                {formatAmount(toCHF(l.shares[0]))} / {formatAmount(toCHF(l.shares[1]))}
              </p>
            ))}
          </details>
          {data.needsReason && (
            <label className="block text-xs text-amber-900">
              Es ist bereits eine Rechnung ausgestellt. Sie wird storniert und ersetzt. Begründung:
              <input className={input} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          )}
          <div className="flex gap-2">
            <button type="button" className={button} onClick={() => setReview(false)} disabled={busy}>Zurück</button>
            <button type="button" className={primary} disabled={busy || (data.needsReason && reason.trim().length < 3)} onClick={() => void issue()}>
              {busy ? "Stelle aus …" : "Beide Rechnungen ausstellen"}
            </button>
          </div>
        </div>
      )}
      {message && <p className="mt-2 text-xs text-gray-600">{message}</p>}
    </div>
  );
}
