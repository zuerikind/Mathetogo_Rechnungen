import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  allocateInvoiceNumber,
  calendarPreflight,
  getInvoicePayload,
  lockInvoiceMonth,
  type InvoicePayload,
} from "@/lib/invoice";
import { DELIVERED_INVOICE_WHERE, isDelivered } from "@/lib/invoice-delivery";
import { resolveSplitDefault, type RecipientPair } from "@/lib/invoice-split-default";
import { buildSplitInvoicePdf } from "@/lib/invoice-pdf";
import { preflightBlockMessage } from "@/lib/invoice-preflight";
import { RevisionError, voidInTx } from "@/lib/invoice-revision";
import { shapeSnapshotFromGeneration, type InvoiceSnapshotPayload } from "@/lib/invoice-snapshot-shape";
import {
  parseRecipients,
  recipientKey,
  splitLines,
  splitPosition,
  toCHF,
  toRappen,
  type SplitDocument,
  type SplitLine,
  type SplitRecipient,
} from "@/lib/invoice-split";
import { INVOICE_BUCKET, splitStoragePath, supabase } from "@/lib/supabase";

function buildDocument(payload: InvoicePayload, now: Date): SplitDocument {
  const family =
    payload.sections.length > 1 || payload.sections.some((s) => s.student.id !== payload.student.id);
  const raw: Omit<SplitLine, "shares">[] = [
    ...payload.sections.flatMap((section) =>
      section.sessions.map((s) => ({
        date: s.date.toISOString(),
        durationMin: s.durationMin,
        text: `Nachhilfe · ${section.student.subject}${family ? ` · ${section.student.name}` : ""}`,
        fullRappen: toRappen(s.amountCHF),
      }))
    ),
    ...payload.subscriptionLines.map((l) => ({
      date: null,
      durationMin: null,
      text: l.description,
      fullRappen: toRappen(l.amountCHF),
    })),
  ];
  const { lines, totalRappen, totals } = splitLines(raw);
  if (totalRappen !== toRappen(payload.totalCHF)) {
    throw new RevisionError("Positionen und Gesamtbetrag stimmen nicht überein — nichts ausgestellt.", 500);
  }
  const others = payload.sections.map((s) => s.student).filter((s) => s.id !== payload.student.id);
  return {
    studentName: [payload.student.name, ...others.map((s) => s.name)].join(" & "),
    year: payload.year,
    month: payload.month,
    periodLabel: payload.periodLabel,
    issuedAt: now.toISOString(),
    totalRappen,
    totals,
    lines,
    tutor: payload.tutor,
    original: shapeSnapshotFromGeneration({
      payload,
      invoice: { id: "", revision: 1, pdfPath: null, createdAt: now, sentAt: null, paidAt: null },
      generatedAt: now,
    }),
  };
}

/** Der Anteil einer Rechnung in der Form des normalen Rechnungs-Snapshots. */
function shareSnapshot(
  doc: SplitDocument,
  position: 1 | 2,
  meta: { invoiceId: string; invoiceNumber: string; recipient: SplitRecipient }
): InvoiceSnapshotPayload & { recipient: SplitRecipient; splitPosition: number } {
  const lineShares = doc.lines.map((l) => l.shares[position - 1]);
  let i = 0;
  const sections = doc.original.sections.map((section) => {
    const sessions = section.sessions.map((s) => ({ ...s, amountCHF: toCHF(lineShares[i++]) }));
    return { ...section, sessions, subtotalCHF: toCHF(sessions.reduce((a, s) => a + toRappen(s.amountCHF), 0)) };
  });
  const subscriptionLines = doc.original.subscriptionLines.map((l) => ({ ...l, amountCHF: toCHF(lineShares[i++]) }));
  return {
    ...doc.original,
    invoiceId: meta.invoiceId,
    invoiceNumber: meta.invoiceNumber,
    totalCHF: toCHF(doc.totals[position - 1]),
    sessionsSubtotalCHF: toCHF(sections.reduce((a, s) => a + toRappen(s.subtotalCHF), 0)),
    subscriptionTotalCHF: toCHF(subscriptionLines.reduce((a, l) => a + toRappen(l.amountCHF), 0)),
    sections,
    subscriptionLines,
    pdfPath: splitStoragePath(meta.invoiceId),
    recipient: meta.recipient,
    splitPosition: position,
  };
}

const monthRows = (db: Pick<typeof prisma, "invoice">, studentId: string, year: number, month: number) =>
  db.invoice.findMany({
    where: { studentId, year, month },
    orderBy: { splitPart: "asc" },
    include: { payments: { where: { reversedOn: null } }, split: true },
  });

type MonthRow = Awaited<ReturnType<typeof monthRows>>[number];

function paymentBlock(active: MonthRow[]): string | null {
  const paid = active.find((r) => r.paidAt || r.payments.length > 0);
  return paid
    ? `Auf Rechnung ${paid.invoiceNumber} ist bereits ein Zahlungseingang erfasst. Es wird nichts neu ausgestellt, ` +
        `bis er geklärt ist (Rechnungen → «Nicht bezahlt» bzw. «Zahlungen» → Stornieren).`
    : null;
}

const view = (r: MonthRow) => ({
  id: r.id,
  invoiceNumber: r.invoiceNumber,
  totalCHF: r.totalCHF,
  position: r.splitPart > 0 ? splitPosition(r.splitPart) : null,
  recipient: (r.recipientJson as unknown as SplitRecipient | null) ?? null,
  paidCHF: r.payments.length > 0 ? toCHF(r.payments.reduce((a, p) => a + toRappen(p.amountCHF), 0)) : r.paidAt ? r.totalCHF : 0,
  paidAt: r.paidAt,
  voidedAt: r.voidedAt,
  delivered: isDelivered(r),
  splitId: r.splitId,
  settlementTotalCHF: r.split?.totalCHF ?? null,
});

/** Dauerhafte Einstellung des Schülers; liest nur. */
export async function getSplitDefault(db: Pick<typeof prisma, "invoice" | "studentSplitDefault">, studentId: string) {
  const saved = await db.studentSplitDefault.findUnique({ where: { studentId } });
  // Nur ohne gespeicherte Einstellung nötig: die letzte gültige (nicht stornierte, ausgestellte) Abrechnung.
  let last: RecipientPair | null = null;
  if (!saved) {
    const latest = await db.invoice.findFirst({
      where: { studentId, voidedAt: null, ...DELIVERED_INVOICE_WHERE },
      orderBy: [{ year: "desc" }, { month: "desc" }, { createdAt: "desc" }],
      select: { splitId: true, splitPart: true },
    });
    if (latest && latest.splitPart > 0 && latest.splitId) {
      const parts = await db.invoice.findMany({
        where: { splitId: latest.splitId, voidedAt: null, splitPart: { gt: 0 } },
        select: { splitPart: true, recipientJson: true },
      });
      const byPos = (pos: 1 | 2) => parts.find((p) => splitPosition(p.splitPart) === pos)?.recipientJson;
      try {
        last = parseRecipients([byPos(1), byPos(2)]);
      } catch {
        last = null;
      }
    }
  }
  return resolveSplitDefault(saved, last);
}

/** «50/50 speichern»: Standard und beide Adressen festlegen. Stellt nichts aus. */
export async function enableSplitDefault(studentId: string, rawRecipients: unknown, actor: string) {
  let recipients: RecipientPair;
  try {
    recipients = parseRecipients(rawRecipients);
  } catch (error) {
    throw new RevisionError((error as Error).message, 400);
  }
  const student = await prisma.student.findUnique({ where: { id: studentId }, select: { id: true } });
  if (!student) throw new RevisionError("Schüler nicht gefunden.", 404);
  await saveSplitDefault(prisma, studentId, recipients, actor);
  return getSplitDefault(prisma, studentId);
}

/**
 * Monatsdownload: stellt für einen Schüler mit aktivem 50/50-Standard beide Teilrechnungen aus
 * (dieselbe Logik und Sperre wie «Beide Rechnungen ausstellen»; Wiederholungen liefern dieselben
 * zwei Rechnungen). null = Standard nicht aktiv oder nichts abrechenbar. Versendet nichts.
 */
export async function issueDefaultSplit(studentId: string, year: number, month: number, actor: string) {
  const def = await getSplitDefault(prisma, studentId);
  if (!def.enabled || !def.recipients) return null;
  const payload = await getInvoicePayload(studentId, year, month);
  if (payload.totalCHF <= 0) return null;
  return issueSplit(
    { studentId, year, month, recipients: def.recipients, expectedTotalRappen: toRappen(payload.totalCHF) },
    actor
  );
}

/** Ausdrücklicher Widerruf (erst nach Bestätigung im Dialog). Berührt keine Rechnung. */
export async function disableSplitDefault(studentId: string, actor: string) {
  const student = await prisma.student.findUnique({ where: { id: studentId }, select: { id: true } });
  if (!student) throw new RevisionError("Schüler nicht gefunden.", 404);
  const current = await getSplitDefault(prisma, studentId);
  await prisma.studentSplitDefault.upsert({
    where: { studentId },
    create: {
      studentId, enabled: false, updatedBy: actor,
      recipientsJson: (current.recipients ?? undefined) as unknown as Prisma.InputJsonValue | undefined,
    },
    update: { enabled: false, updatedBy: actor },
  });
  return getSplitDefault(prisma, studentId);
}

/** Alles, was der Dialog vor dem Ausstellen zeigt. Schreibt keine Rechnung. */
export async function previewSplit(studentId: string, year: number, month: number) {
  const rows = await monthRows(prisma, studentId, year, month);
  const active = rows.filter((r) => !r.voidedAt);
  const past = await prisma.invoice.findMany({
    where: { studentId, splitPart: { gt: 0 } },
    orderBy: [{ createdAt: "desc" }, { splitPart: "asc" }],
    select: { recipientJson: true },
  });
  const known = new Map<string, SplitRecipient>();
  for (const p of past) {
    const r = p.recipientJson as unknown as SplitRecipient | null;
    if (r && !known.has(recipientKey(r))) known.set(recipientKey(r), r);
  }

  let doc: SplitDocument | null = null;
  let unbillable: string | null = null;
  try {
    const payload = await getInvoicePayload(studentId, year, month);
    if (payload.totalCHF > 0) doc = buildDocument(payload, new Date());
    else unbillable = "Für diesen Monat ist nichts abrechenbar.";
  } catch (error) {
    unbillable = error instanceof Error ? error.message : "Nicht abrechenbar.";
  }

  return {
    studentName: doc?.studentName ?? "",
    periodLabel: doc?.periodLabel ?? "",
    totalRappen: doc?.totalRappen ?? 0,
    totals: doc?.totals ?? ([0, 0] as [number, number]),
    lines: doc?.lines ?? [],
    invoices: rows.map(view),
    knownRecipients: Array.from(known.values()),
    needsReason: active.some(isDelivered),
    blocked: paymentBlock(active) ?? unbillable,
    splitDefault: await getSplitDefault(prisma, studentId),
  };
}

const saveSplitDefault = (
  tx: Pick<typeof prisma, "studentSplitDefault">, studentId: string, recipients: RecipientPair, actor: string
) => {
  const recipientsJson = recipients as unknown as Prisma.InputJsonValue;
  return tx.studentSplitDefault.upsert({
    where: { studentId },
    create: { studentId, enabled: true, recipientsJson, updatedBy: actor },
    update: { enabled: true, recipientsJson, updatedBy: actor },
  });
};

/**
 * Stellt beide Teilrechnungen gemeinsam aus — eine Transaktion unter der
 * Monatssperre. Wiederholte oder parallele Anfragen mit gleichem Inhalt
 * erhalten dieselben zwei Rechnungen zurueck.
 */
export async function issueSplit(
  input: {
    studentId: string;
    year: number;
    month: number;
    recipients: unknown;
    expectedTotalRappen: number;
    reason?: string;
  },
  actor: string
) {
  const { studentId, year, month } = input;
  let recipients: [SplitRecipient, SplitRecipient];
  try {
    recipients = parseRecipients(input.recipients);
  } catch (error) {
    throw new RevisionError((error as Error).message, 400);
  }
  const reason = (input.reason ?? "").trim();

  const payload = await getInvoicePayload(studentId, year, month);
  const now = new Date();
  if (payload.totalCHF <= 0) throw new RevisionError("Für diesen Monat ist nichts abrechenbar.", 409);
  const doc = buildDocument(payload, now);
  if (doc.totalRappen < 2) throw new RevisionError("Der Betrag lässt sich nicht aufteilen.", 409);
  if (doc.totalRappen !== input.expectedTotalRappen) {
    throw new RevisionError("Der Betrag hat sich seit der Vorschau geändert. Bitte Vorschau neu laden.", 409);
  }
  const blocking = await calendarPreflight(payload.sessions.map((s) => s.id));
  if (blocking.length > 0) throw new RevisionError(preflightBlockMessage(blocking, doc.periodLabel), 409);
  const sessionIds = JSON.stringify(payload.sessions.map((s) => s.id));

  const result = await prisma.$transaction(
    async (tx) => {
      await lockInvoiceMonth(tx, studentId, year, month);
      const rows = await monthRows(tx, studentId, year, month);
      const active = rows.filter((r) => !r.voidedAt);

      // Dieselbe Aufteilung steht schon: Doppelklick, Wiederholung, zweiter Tab.
      const first = active[0];
      const same =
        active.length === 2 &&
        first.split !== null &&
        active.every(
          (r) =>
            r.splitPart > 0 &&
            r.splitId === first.splitId &&
            recipientKey(r.recipientJson as unknown as SplitRecipient) ===
              recipientKey(recipients[splitPosition(r.splitPart) - 1])
        ) &&
        first.split.totalCHF === toCHF(doc.totalRappen) &&
        (first.split.documentJson as unknown as SplitDocument).original.sessionIds.join() ===
          doc.original.sessionIds.join();
      if (same) {
        await saveSplitDefault(tx, studentId, recipients, actor);
        return { created: false, splitId: first.splitId!, invoiceIds: active.map((r) => r.id) };
      }

      const blocked = paymentBlock(active);
      if (blocked) throw new RevisionError(blocked, 409);
      const delivered = active.filter(isDelivered);
      if (delivered.length > 0 && reason.length < 3) {
        throw new RevisionError(
          `Für diesen Monat ist bereits ${delivered.map((r) => r.invoiceNumber).join(", ")} ausgestellt. ` +
            `Zum Ersetzen (Storno und Neuausstellung) bitte eine Begründung angeben.`,
          409
        );
      }
      const draft = active.find((r) => !isDelivered(r) && r.splitPart === 0);

      const split = await tx.invoiceSplit.create({
        data: {
          studentId, year, month,
          totalCHF: toCHF(doc.totalRappen),
          documentJson: doc as unknown as Prisma.InputJsonValue,
          createdBy: actor,
        },
      });

      for (const old of delivered) {
        await voidInTx(tx, old.id, actor, `${reason} (ersetzt durch Abrechnung ${split.id})`);
        await tx.invoice.update({ where: { id: old.id }, data: { replacedBySplitId: split.id } });
      }

      const lastPart = Math.max(0, ...rows.map((r) => r.splitPart));
      const base = lastPart + (lastPart % 2);
      const invoiceIds: string[] = [];
      for (const position of [1, 2] as const) {
        const recipient = recipients[position - 1];
        const data = {
          splitPart: base + position,
          splitId: split.id,
          totalCHF: toCHF(doc.totals[position - 1]),
          sessionIds,
          recipientJson: recipient as unknown as Prisma.InputJsonValue,
          issuedAt: now,
        };
        let id: string;
        let invoiceNumber: string;
        if (position === 1 && draft) {
          // Der Entwurf wird zur ersten Teilrechnung und behaelt seine Nummer.
          id = draft.id;
          invoiceNumber = draft.invoiceNumber || (await allocateInvoiceNumber(tx, year));
          const claimed = await tx.invoice.updateMany({
            where: { id, splitPart: 0, sentAt: null, paidAt: null, firstDownloadedAt: null, voidedAt: null },
            data: { ...data, invoiceNumber, pdfPath: null },
          });
          if (claimed.count === 0) throw new RevisionError("Der Entwurf wurde inzwischen verändert. Bitte neu laden.", 409);
        } else {
          invoiceNumber = await allocateInvoiceNumber(tx, year);
          ({ id } = await tx.invoice.create({
            data: { ...data, studentId, year, month, invoiceNumber },
            select: { id: true },
          }));
        }
        const snapshot = shareSnapshot(doc, position, { invoiceId: id, invoiceNumber, recipient });
        const json = snapshot as unknown as Prisma.InputJsonValue;
        await tx.invoice.update({ where: { id }, data: { generatedPayloadJson: json } });
        await tx.invoiceSnapshot.upsert({
          where: { invoiceId_revision: { invoiceId: id, revision: 1 } },
          update: {},
          create: { invoiceId: id, revision: 1, invoiceNumber, totalCHF: snapshot.totalCHF, payloadJson: json, pdfPath: snapshot.pdfPath },
        });
        await tx.invoiceAuditLog.create({
          data: {
            invoiceId: id,
            action: "split_issued",
            actor,
            afterJson: {
              splitId: split.id, invoiceNumber, totalCHF: snapshot.totalCHF,
              settlementTotalCHF: toCHF(doc.totalRappen), replaces: delivered.map((r) => r.id),
            },
            note: `Als Teilrechnung ${position}/2 ausgestellt.${reason ? ` Begründung: ${reason}` : ""}`,
          },
        });
        invoiceIds.push(id);
      }
      // Erst hier, in derselben Transaktion: nur eine erfolgreich ausgestellte Aufteilung legt den Standard fest.
      await saveSplitDefault(tx, studentId, recipients, actor);
      return { created: true, splitId: split.id, invoiceIds };
    },
    { timeout: 20_000, maxWait: 10_000 }
  );

  // Die Rechnungen stehen. Ein PDF-Fehler hier aendert daran nichts: der Download baut es nach.
  const pdfPending: string[] = [];
  for (const id of result.invoiceIds) {
    try {
      await ensureSplitPdf(id);
    } catch (error) {
      console.error("[split] PDF noch nicht abgelegt:", id, error);
      pdfPending.push(id);
    }
  }
  return { ...result, pdfPending };
}

/** Gespeichertes PDF einer Teilrechnung; fehlt es, entsteht es aus dem eingefrorenen Inhalt. Ueberschreibt nie. */
export async function ensureSplitPdf(invoiceId: string): Promise<Buffer> {
  const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: { split: true } });
  if (!invoice?.split) throw new RevisionError("Teilrechnung nicht gefunden.", 404);
  const path = splitStoragePath(invoice.id);
  const bucket = supabase.storage.from(INVOICE_BUCKET);
  const stored = async () => {
    const { data } = await bucket.download(path);
    return data ? Buffer.from(await data.arrayBuffer()) : null;
  };

  let pdf: Buffer | null = await stored();
  if (!pdf) {
    const built = await buildSplitInvoicePdf({
      doc: invoice.split.documentJson as unknown as SplitDocument,
      position: splitPosition(invoice.splitPart),
      invoiceNumber: invoice.invoiceNumber,
      recipient: invoice.recipientJson as unknown as SplitRecipient,
    });
    const { error } = await bucket.upload(path, built, { contentType: "application/pdf", upsert: false });
    // Ein paralleler Aufruf war schneller: dann gilt dessen Datei.
    pdf = error ? await stored() : built;
    if (!pdf) throw new Error(`PDF-Upload fehlgeschlagen: ${error?.message}`);
  }
  if (!invoice.pdfPath) await prisma.invoice.update({ where: { id: invoice.id }, data: { pdfPath: path } });
  return pdf;
}
