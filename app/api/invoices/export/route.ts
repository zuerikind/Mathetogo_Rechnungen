import { NextRequest, NextResponse } from "next/server";
import JSZip from "jszip";
import { auth } from "@/auth";
import { buildExport, isDay, toCsv, zurichDay } from "@/lib/invoice-balance";
import { loadExportInvoices } from "@/lib/invoice-export";
import { routeError } from "@/lib/route-error";

export const dynamic = "force-dynamic";

/** Treuhaender-Export per Stichtag: drei CSV-Dateien in einem ZIP. Nur lesend. */
export async function GET(req: NextRequest) {
  if (!(await auth())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const asOf = req.nextUrl.searchParams.get("stichtag") ?? zurichDay(new Date());
  if (!isDay(asOf)) return NextResponse.json({ error: "stichtag als JJJJ-MM-TT angeben." }, { status: 400 });
  try {
    const lists = buildExport(await loadExportInvoices(), asOf);
    const zip = new JSZip();
    zip.file(`rechnungen_${asOf}.csv`, toCsv(lists.rechnungen));
    zip.file(`zahlungen_${asOf}.csv`, toCsv(lists.zahlungen));
    zip.file(`offene_posten_${asOf}.csv`, toCsv(lists.offen));
    return new Response(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="treuhaender_${asOf}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return routeError(error, "Export fehlgeschlagen.");
  }
}
