import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { disableSplitDefault, enableSplitDefault, issueSplit, previewSplit } from "@/lib/invoice-split-service";
import { routeError } from "@/lib/route-error";

export const dynamic = "force-dynamic";

function period(studentId: unknown, year: unknown, month: unknown) {
  const y = Number(year);
  const m = Number(month);
  if (typeof studentId !== "string" || !studentId || !Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return null;
  return { studentId, year: y, month: m };
}
const missing = () => NextResponse.json({ error: "studentId, year und month sind erforderlich." }, { status: 400 });

/** Vorschau. */
export async function GET(req: NextRequest) {
  if (!(await auth())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const q = req.nextUrl.searchParams;
  const p = period(q.get("studentId"), q.get("year"), q.get("month"));
  if (!p) return missing();
  try {
    return NextResponse.json(await previewSplit(p.studentId, p.year, p.month));
  } catch (error) {
    return routeError(error, "Vorschau fehlgeschlagen.");
  }
}

/** Beide Rechnungen gemeinsam ausstellen. Versendet nichts. */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const p = period(body.studentId, body.year, body.month);
  if (!p) return missing();
  try {
    const input = {
      ...p,
      recipients: body.recipients,
      expectedTotalRappen: Number(body.expectedTotalRappen),
      reason: typeof body.reason === "string" ? body.reason : "",
    };
    return NextResponse.json(await issueSplit(input, session.user?.email ?? "unbekannt"));
  } catch (error) {
    return routeError(error, "Ausstellen fehlgeschlagen.");
  }
}

/**
 * Standard festlegen oder zurückstellen — stellt nie eine Rechnung aus.
 * enabled:true + recipients = «50/50 speichern»; enabled:false = Auf Einzelrechnung umstellen.
 */
export async function PATCH(req: NextRequest) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  if (typeof body.studentId !== "string" || !body.studentId || typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "studentId und enabled sind erforderlich." }, { status: 400 });
  }
  const actor = session.user?.email ?? "unbekannt";
  try {
    return NextResponse.json({
      splitDefault: body.enabled
        ? await enableSplitDefault(body.studentId, body.recipients, actor)
        : await disableSplitDefault(body.studentId, actor),
    });
  } catch (error) {
    return routeError(error, "Umstellen fehlgeschlagen.");
  }
}
