import "server-only";
import { prisma } from "@/lib/prisma";
import { lockInvoiceMonth, type InvoiceTx } from "@/lib/invoice";
import { dbDay, isDay, zurichDay } from "@/lib/invoice-balance";
import { isDelivered } from "@/lib/invoice-delivery";
import { freezeInvoiceSnapshot } from "@/lib/invoice-download";
import { RevisionError } from "@/lib/invoice-revision";
import { toCHF, toRappen } from "@/lib/invoice-split";

const asDate = (day: string) => new Date(`${day}T00:00:00Z`);
/** Mittag UTC liegt in Zuerich auf demselben Tag. */
const noon = (day: string) => new Date(`${day}T12:00:00Z`);

export async function listPayments(invoiceId: string) {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { payments: { orderBy: [{ paidOn: "asc" }, { createdAt: "asc" }] } },
  });
  if (!invoice) throw new RevisionError("Rechnung nicht gefunden.", 404);
  const active = invoice.payments.filter((p) => !p.reversedOn);
  const markedOnly = Boolean(invoice.paidAt) && active.length === 0;
  const total = toRappen(invoice.totalCHF);
  const paid = markedOnly ? total : active.reduce((a, p) => a + toRappen(p.amountCHF), 0);
  return {
    invoiceNumber: invoice.invoiceNumber,
    totalCHF: invoice.totalCHF,
    paidCHF: toCHF(paid),
    openCHF: invoice.voidedAt ? 0 : toCHF(total - paid),
    markedPaidWithoutPayment: markedOnly,
    payments: invoice.payments.map((p) => ({
      id: p.id,
      paidOn: dbDay(p.paidOn),
      amountCHF: p.amountCHF,
      method: p.method,
      note: p.note,
      reversedOn: p.reversedOn ? dbDay(p.reversedOn) : null,
      reverseReason: p.reverseReason,
    })),
  };
}

/** paidAt folgt den Zahlungen: gesetzt, sobald der Betrag gedeckt ist. */
async function syncPaidAt(tx: InvoiceTx, invoiceId: string): Promise<void> {
  const invoice = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { payments: { where: { reversedOn: null }, orderBy: { paidOn: "desc" } } },
  });
  const paid = invoice.payments.reduce((a, p) => a + toRappen(p.amountCHF), 0);
  const complete = invoice.payments.length > 0 && paid >= toRappen(invoice.totalCHF);
  const paidAt = complete ? noon(dbDay(invoice.payments[0].paidOn)) : null;
  await tx.invoice.update({
    where: { id: invoiceId },
    data: { paidAt, ...(complete && !invoice.sentAt ? { sentAt: paidAt } : {}) },
  });
}

async function withInvoiceLock(invoiceId: string, run: (tx: InvoiceTx) => Promise<void>): Promise<void> {
  const key = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    select: { studentId: true, year: true, month: true },
  });
  if (!key) throw new RevisionError("Rechnung nicht gefunden.", 404);
  await prisma.$transaction(
    async (tx) => {
      await lockInvoiceMonth(tx, key.studentId, key.year, key.month);
      await run(tx);
    },
    { timeout: 15_000, maxWait: 10_000 }
  );
}

export async function recordPayment(
  invoiceId: string,
  input: { id?: unknown; paidOn?: unknown; amountCHF?: unknown; method?: unknown; note?: unknown },
  actor: string
) {
  // Die ID kommt aus dem Formular: ein zweiter Klick legt keine zweite Zahlung an.
  const id = typeof input.id === "string" && /^[\w-]{8,64}$/.test(input.id) ? input.id : null;
  const { paidOn, method } = input;
  const amount = Number(input.amountCHF);
  const rappen = toRappen(amount);
  if (!id) throw new RevisionError("Zahlungs-ID fehlt.", 400);
  if (!isDay(paidOn) || paidOn > zurichDay(new Date())) {
    throw new RevisionError("Zahlungsdatum fehlt oder liegt in der Zukunft.", 400);
  }
  if (!Number.isFinite(amount) || rappen <= 0 || Math.abs(amount * 100 - rappen) > 1e-6) {
    throw new RevisionError("Betrag muss positiv sein und höchstens zwei Nachkommastellen haben.", 400);
  }
  if (method !== "bank" && method !== "twint") throw new RevisionError("Zahlungsart: Bank oder TWINT.", 400);
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 200) || null : null;

  const before = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  // Wie beim Status «bezahlt»: der Stand wird eingefroren, bevor Geld darauf gebucht wird.
  if (before && isDelivered(before) && !before.voidedAt) await freezeInvoiceSnapshot(invoiceId, actor, "Status: bezahlt");

  await withInvoiceLock(invoiceId, async (tx) => {
    const same = await tx.invoicePayment.findUnique({ where: { id } });
    if (same) {
      if (same.invoiceId !== invoiceId || toRappen(same.amountCHF) !== rappen) {
        throw new RevisionError("Diese Zahlungs-ID ist bereits vergeben.", 409);
      }
      return;
    }
    const invoice = await tx.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      include: { payments: { where: { reversedOn: null } } },
    });
    if (invoice.voidedAt) throw new RevisionError("Die Rechnung ist storniert.", 409);
    if (!isDelivered(invoice)) throw new RevisionError("Auf einen Entwurf wird nichts gebucht — zuerst ausstellen.", 409);
    if (invoice.paidAt && invoice.payments.length === 0) {
      throw new RevisionError("Bereits als bezahlt markiert. Zuerst «Nicht bezahlt», dann die Zahlung erfassen.", 409);
    }
    const open = toRappen(invoice.totalCHF) - invoice.payments.reduce((a, p) => a + toRappen(p.amountCHF), 0);
    if (rappen > open) throw new RevisionError(`Offen sind nur CHF ${toCHF(open).toFixed(2)}.`, 409);
    await tx.invoicePayment.create({
      data: { id, invoiceId, paidOn: asDate(paidOn), amountCHF: toCHF(rappen), method, note, createdBy: actor },
    });
    await syncPaidAt(tx, invoiceId);
    await tx.invoiceAuditLog.create({
      data: { invoiceId, action: "payment_recorded", actor, afterJson: { paymentId: id, paidOn, amountCHF: toCHF(rappen), method } },
    });
  });
  return listPayments(invoiceId);
}

/** Korrektur einer Zahlung: sie bleibt stehen und gilt ab `reversedOn` nicht mehr. */
export async function reversePayment(
  invoiceId: string,
  input: { paymentId?: unknown; reversedOn?: unknown; reason?: unknown },
  actor: string
) {
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const { reversedOn } = input;
  if (reason.length < 3) throw new RevisionError("Bitte eine Begründung angeben.", 400);
  if (!isDay(reversedOn) || reversedOn > zurichDay(new Date())) {
    throw new RevisionError("Wirkungsdatum fehlt oder liegt in der Zukunft.", 400);
  }

  await withInvoiceLock(invoiceId, async (tx) => {
    const payment = await tx.invoicePayment.findFirst({ where: { id: String(input.paymentId), invoiceId } });
    if (!payment) throw new RevisionError("Zahlung nicht gefunden.", 404);
    if (payment.reversedOn) return;
    if (reversedOn < dbDay(payment.paidOn)) throw new RevisionError("Das Storno kann nicht vor der Zahlung wirken.", 400);
    await tx.invoicePayment.update({
      where: { id: payment.id },
      data: { reversedOn: asDate(reversedOn), reversedAt: new Date(), reverseReason: reason },
    });
    await syncPaidAt(tx, invoiceId);
    await tx.invoiceAuditLog.create({
      data: { invoiceId, action: "payment_reversed", actor, afterJson: { paymentId: payment.id, reversedOn, reason } },
    });
  });
  return listPayments(invoiceId);
}
