import { NextResponse } from "next/server";
import { RevisionError } from "@/lib/invoice-revision";

export function routeError(error: unknown, fallback: string): NextResponse {
  return NextResponse.json(
    { error: error instanceof Error ? error.message : fallback },
    { status: error instanceof RevisionError ? error.status : 500 }
  );
}
