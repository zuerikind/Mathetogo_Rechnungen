"use client";

import { useEffect, useState } from "react";
import { zurichDay } from "@/lib/invoice-balance";
import { formatAmount } from "@/lib/invoice-format";

type Data = {
  invoiceNumber: string; totalCHF: number; paidCHF: number; openCHF: number; markedPaidWithoutPayment: boolean;
  payments: { id: string; paidOn: string; amountCHF: number; method: string; reversedOn: string | null; reverseReason: string | null }[];
};

const input = "min-w-0 rounded-lg border border-gray-200 bg-gray-50 px-2 py-1.5 text-sm";

export function PaymentsDialog({ invoiceId, onClose }: { invoiceId: string; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [paidOn, setPaidOn] = useState(() => zurichDay(new Date()));
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("bank");
  // Bleibt bis zum Erfolg gleich: ein zweiter Klick bucht nicht doppelt.
  const [paymentId, setPaymentId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const call = async (init?: RequestInit): Promise<boolean> => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/invoices/${invoiceId}/payments`, init);
      const body = await res.json();
      if (!res.ok) { setError(body.error ?? "Fehlgeschlagen."); return false; }
      setData(body as Data);
      setAmount((body as Data).openCHF > 0 ? (body as Data).openCHF.toFixed(2) : "");
      return true;
    } catch {
      setError("Keine Antwort. Bitte erneut versuchen.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void call(); }, [invoiceId]);

  const send = (method_: string, body: object) =>
    call({ method: method_, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const reverse = (id: string, day: string) => {
    const reason = window.prompt("Begründung für das Storno dieser Zahlung:");
    if (!reason) return;
    const reversedOn = window.prompt("Wirksam ab (JJJJ-MM-TT). Bei einem Erfassungsfehler das Zahlungsdatum angeben:", zurichDay(new Date()));
    if (reversedOn) void send("PATCH", { paymentId: id, reversedOn: reversedOn || day, reason });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div role="dialog" aria-label="Zahlungen" className="max-h-[90vh] w-full max-w-md overflow-auto rounded-2xl bg-white p-5 shadow-xl">
        <h3 className="text-base font-semibold text-gray-900">Zahlungen {data?.invoiceNumber}</h3>
        {data && (
          <>
            <p className="mt-1 text-sm text-gray-600">
              Betrag {formatAmount(data.totalCHF)} · bezahlt {formatAmount(data.paidCHF)} · offen {formatAmount(data.openCHF)}
            </p>
            {data.markedPaidWithoutPayment && (
              <p className="mt-2 text-xs text-amber-900">Als bezahlt markiert, ohne erfasste Zahlung.</p>
            )}
            <ul className="mt-3 space-y-1 text-sm">
              {data.payments.map((p) => (
                <li key={p.id} className="flex flex-wrap justify-between gap-2 rounded-lg bg-gray-50 px-2 py-1.5">
                  <span className={p.reversedOn ? "text-gray-400 line-through" : ""}>
                    {p.paidOn} · {p.method === "twint" ? "TWINT" : "Bank"} · {formatAmount(p.amountCHF)}
                  </span>
                  {p.reversedOn ? (
                    <span className="text-xs text-gray-500">storniert ab {p.reversedOn}: {p.reverseReason}</span>
                  ) : (
                    <button type="button" className="text-xs text-red-700" disabled={busy} onClick={() => reverse(p.id, p.paidOn)}>Stornieren</button>
                  )}
                </li>
              ))}
            </ul>
            {data.openCHF > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                <input aria-label="Zahlungsdatum" type="date" className={input} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
                <input aria-label="Betrag CHF" type="number" step="0.01" min="0.01" className={`${input} w-28`} value={amount} onChange={(e) => setAmount(e.target.value)} />
                <select aria-label="Zahlungsart" className={input} value={method} onChange={(e) => setMethod(e.target.value)}>
                  <option value="bank">Bank</option>
                  <option value="twint">TWINT</option>
                </select>
                <button
                  type="button"
                  disabled={busy || !amount}
                  className="rounded-lg bg-[#4A7FC1] px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-40"
                  onClick={() => void send("POST", { id: paymentId, paidOn, amountCHF: Number(amount), method }).then((ok) => { if (ok) setPaymentId(crypto.randomUUID()); })}
                >
                  Erfassen
                </button>
              </div>
            )}
          </>
        )}
        {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
        <div className="mt-4 flex justify-end">
          <button type="button" onClick={onClose} className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-600">Schliessen</button>
        </div>
      </div>
    </div>
  );
}
