import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { listPayments, recordPayment, reversePayment } from "@/lib/invoice-payments";
import { routeError } from "@/lib/route-error";

export const dynamic = "force-dynamic";
type Ctx = { params: { id: string } };

async function handle(run: (actor: string) => Promise<unknown>) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await run(session.user?.email ?? "unbekannt"));
  } catch (error) {
    return routeError(error, "Zahlung fehlgeschlagen.");
  }
}

export async function GET(_req: NextRequest, { params }: Ctx) {
  return handle(() => listPayments(params.id));
}
export async function POST(req: NextRequest, { params }: Ctx) {
  return handle(async (actor) => recordPayment(params.id, await req.json().catch(() => ({})), actor));
}
/** Storno einer Zahlung — geloescht wird nichts. */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  return handle(async (actor) => reversePayment(params.id, await req.json().catch(() => ({})), actor));
}
