import "server-only";
import { prisma } from "@/lib/prisma";
import { dbDay, zurichDay, type ExportInvoice } from "@/lib/invoice-balance";
import { DELIVERED_INVOICE_WHERE } from "@/lib/invoice-delivery";
import { getPeriodLabel } from "@/lib/invoice-format";
import { toRappen, type SplitRecipient } from "@/lib/invoice-split";

/** Alle ausgestellten Rechnungen samt Zahlungen und Korrekturen. Entwuerfe fehlen bewusst. */
export async function loadExportInvoices(): Promise<ExportInvoice[]> {
  const rows = await prisma.invoice.findMany({
    where: DELIVERED_INVOICE_WHERE,
    include: { student: { select: { name: true } }, payments: true },
  });
  const logs = await prisma.invoiceAuditLog.findMany({
    where: { invoiceId: { in: rows.map((r) => r.id) }, action: { in: ["revised", "voided"] } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => {
    const own = logs.filter((l) => l.invoiceId === r.id);
    const generated = (r.generatedPayloadJson as { frozenAt?: string } | null)?.frozenAt;
    // Rechnungsdatum: ausdrueckliche Ausstellung, sonst die frueheste bekannte Spur des Dokuments.
    const delivered = [r.firstDownloadedAt, r.sentAt]
      .filter((d): d is Date => d !== null)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    const issued = r.issuedAt ?? (r.revision === 1 && generated ? new Date(generated) : null) ?? delivered ?? r.createdAt;
    const recipient = r.recipientJson as unknown as SplitRecipient | null;
    const voidLog = own.find((l) => l.action === "voided")?.afterJson as { reason?: string } | null | undefined;
    return {
      invoiceNumber: r.invoiceNumber,
      settlementId: r.splitId ?? r.id,
      recipient: recipient?.name ?? r.student.name,
      student: r.student.name,
      period: getPeriodLabel(r.month, r.year),
      issuedOn: zurichDay(issued),
      revision: r.revision,
      rappen: toRappen(r.totalCHF),
      earlier: own
        .filter((l) => l.action === "revised")
        .map((l) => ({
          until: zurichDay(l.createdAt),
          rappen: toRappen(Number((l.beforeJson as { totalCHF?: number } | null)?.totalCHF ?? r.totalCHF)),
        })),
      voidedOn: r.voidedAt ? zurichDay(r.voidedAt) : null,
      voidReason: voidLog?.reason ?? "",
      replacedBy: r.replacedBySplitId ?? "",
      payments: r.payments.map((p) => ({
        paidOn: dbDay(p.paidOn),
        rappen: toRappen(p.amountCHF),
        method: p.method,
        reversedOn: p.reversedOn ? dbDay(p.reversedOn) : null,
      })),
      markedPaidOn: r.paidAt && r.payments.length === 0 ? zurichDay(r.paidAt) : null,
    };
  });
}
