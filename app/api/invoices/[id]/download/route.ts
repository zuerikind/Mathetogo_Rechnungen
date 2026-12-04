import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import {
  calendarPreflight,
  getInvoicePdfDownloadBaseName,
  getPeriodLabel,
  parseInvoiceSessionIds,
} from "@/lib/invoice";
import { recordInvoiceDownload } from "@/lib/invoice-download";
import { splitPdfFileName, splitPosition } from "@/lib/invoice-split";
import { ensureSplitPdf } from "@/lib/invoice-split-service";
import { preflightBlockMessage } from "@/lib/invoice-preflight";
import { INVOICE_BUCKET, invoiceStoragePath, supabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

type LoadResult =
  | { ok: true; invoiceId: string; pdfBuffer: Buffer; fileName: string }
  | { ok: false; response: NextResponse };

/**
 * Auth prüfen und die PDF aus dem privaten Bucket holen — ohne jede Nebenwirkung.
 * Beide Methoden teilen sich das; nur POST protokolliert anschliessend.
 */
async function loadInvoicePdf(invoiceId: string, revisionParam: string | null): Promise<LoadResult> {
  const session = await auth();
  if (!session) {
    return { ok: false, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }

  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    select: {
      id: true,
      studentId: true,
      year: true,
      month: true,
      pdfPath: true,
      revision: true,
      splitPart: true,
      student: { select: { name: true } },
    },
  });

  if (!invoice) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Rechnung nicht gefunden." }, { status: 404 }),
    };
  }
  // Teilrechnung: fehlt das PDF (fehlgeschlagener Upload), entsteht es hier aus
  // dem eingefrorenen Inhalt neu — gleiche Rechnung, gleiche Nummer.
  if (invoice.splitPart > 0) {
    try {
      const pdfBuffer = await ensureSplitPdf(invoice.id);
      const fileName = splitPdfFileName(invoice.student.name, splitPosition(invoice.splitPart));
      return { ok: true, invoiceId: invoice.id, pdfBuffer, fileName };
    } catch (error) {
      const message = error instanceof Error ? error.message : "unbekannter Fehler";
      return {
        ok: false,
        response: NextResponse.json({ error: `PDF nicht verfügbar: ${message}. Bitte erneut versuchen.` }, { status: 500 }),
      };
    }
  }

  if (!invoice.pdfPath) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Für diese Rechnung existiert noch kein PDF. Bitte zuerst generieren." },
        { status: 409 }
      ),
    };
  }

  // Ohne Parameter die aktuelle Fassung; ?revision=n liefert eine frueher
  // ausgelieferte. Ausgeliefert bleibt ausgeliefert — alte Revisionen muessen
  // abrufbar sein, sonst ist die Versionierung nur halb.
  const revision = revisionParam === null ? invoice.revision : Number(revisionParam);
  if (!Number.isInteger(revision) || revision < 1 || revision > invoice.revision) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: `Revision ${revisionParam} existiert nicht (vorhanden: 1–${invoice.revision}).` },
        { status: 404 }
      ),
    };
  }

  const { data: file, error: downloadError } = await supabase.storage
    .from(INVOICE_BUCKET)
    .download(invoiceStoragePath(invoice.year, invoice.month, invoice.studentId, revision));

  if (downloadError || !file) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "PDF konnte nicht aus dem Speicher geladen werden." },
        { status: 404 }
      ),
    };
  }

  const baseName = getInvoicePdfDownloadBaseName(invoice.student.name, invoice.month, invoice.year);
  return {
    ok: true,
    invoiceId: invoice.id,
    pdfBuffer: Buffer.from(await file.arrayBuffer()),
    // Nur aeltere Fassungen tragen die Revision im Dateinamen — die aktuelle
    // heisst weiter wie bisher, damit sich fuer den Normalfall nichts aendert.
    fileName: revision > 1 ? baseName.replace(/\.pdf$/, `_r${revision}.pdf`) : baseName,
  };
}

function pdfResponse(pdfBuffer: Buffer, fileName: string): Response {
  return new Response(new Uint8Array(pdfBuffer), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Liefert die PDF aus — und sonst nichts.
 *
 * Bewusst nebenwirkungsfrei: Browser holen Links beim Hover oder Scrollen
 * spekulativ vor. Als das Einfrieren noch an diesem GET hing, hat ein solcher
 * Prefetch eine Rechnung als ausgeliefert markiert, ohne dass jemand geklickt hat.
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const loaded = await loadInvoicePdf(params.id, req.nextUrl.searchParams.get("revision"));
  if (!loaded.ok) return loaded.response;
  return pdfResponse(loaded.pdfBuffer, loaded.fileName);
}

/**
 * Auslieferung mit Protokoll: derselbe PDF-Inhalt, aber der Download wird
 * festgehalten (beim ersten Mal Snapshot + Audit-Log). Das ist der Weg, den die
 * Download-Buttons der App nehmen — POST, weil kein Browser POST vorablädt.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const loaded = await loadInvoicePdf(params.id, req.nextUrl.searchParams.get("revision"));
  if (!loaded.ok) return loaded.response;

  // Der ERSTE Download liefert aus: ab hier ist die Rechnung unveraenderlich.
  // Deshalb hier die Vorpruefung — aber nur beim ersten Mal. Ist die Rechnung
  // bereits draussen, waere eine Sperre sinnlos und wuerde nur den Zugriff auf
  // ein zugestelltes Dokument verhindern.
  const row = await prisma.invoice.findUnique({
    where: { id: loaded.invoiceId },
    select: { firstDownloadedAt: true, issuedAt: true, sessionIds: true, month: true, year: true },
  });
  if (row && !row.firstDownloadedAt && !row.issuedAt) {
    const blocking = await calendarPreflight(parseInvoiceSessionIds(row.sessionIds));
    if (blocking.length > 0) {
      return NextResponse.json(
        {
          error: preflightBlockMessage(blocking, getPeriodLabel(row.month, row.year)),
          calendarIssues: blocking.map((i) => ({ key: i.key, reason: i.reason, title: i.title })),
        },
        { status: 409 }
      );
    }
  }

  const session = await auth();
  // Erst nach erfolgreichem Laden protokollieren — ein fehlgeschlagener Abruf
  // darf die Rechnung nicht als heruntergeladen markieren.
  await recordInvoiceDownload(loaded.invoiceId, session?.user?.email ?? "unbekannt", "Einzeldownload");

  return pdfResponse(loaded.pdfBuffer, loaded.fileName);
}
