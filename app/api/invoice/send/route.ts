import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { auth } from "@/auth";
import { freezeInvoiceSnapshot } from "@/lib/invoice-download";
import { prisma } from "@/lib/prisma";
import {
  calendarPreflight,
  formatAmount,
  getPeriodLabel,
  parseInvoiceSessionIds,
} from "@/lib/invoice";
import { preflightBlockMessage } from "@/lib/invoice-preflight";
import { supabase, INVOICE_BUCKET, invoiceStoragePath } from "@/lib/supabase";
import { getTutorProfile } from "@/lib/tutor-profile";

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: "RESEND_API_KEY ist nicht gesetzt." }, { status: 500 });
    }
    const resend = new Resend(apiKey);

    const body = await req.json();
    const invoiceId = body.invoiceId as string;
    const forceResend = Boolean(body.forceResend);

    if (!invoiceId) {
      return NextResponse.json({ error: "invoiceId ist erforderlich." }, { status: 400 });
    }

    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: { student: true },
    });

    if (!invoice) {
      return NextResponse.json({ error: "Rechnung nicht gefunden." }, { status: 404 });
    }

    // Eine stornierte Rechnung ist gegenstandslos — sie darf nicht rausgehen.
    // Bisher gab es hier gar keine Pruefung: mit forceResend ging jedes Dokument.
    if (invoice.voidedAt) {
      return NextResponse.json(
        {
          error:
            `Rechnung ${invoice.invoiceNumber} ist storniert und darf nicht versendet werden.`,
        },
        { status: 409 }
      );
    }

    // Teilrechnungen gehen an einen Elternteil, nicht an die Adresse des Schuelers.
    if (invoice.splitPart > 0) {
      return NextResponse.json(
        { error: "Aufgeteilte Rechnungen bitte herunterladen und selbst an den jeweiligen Empfänger schicken." },
        { status: 409 }
      );
    }

    if (invoice.sentAt && !forceResend) {
      return NextResponse.json(
        {
          error: `Diese Rechnung wurde bereits am ${new Intl.DateTimeFormat("de-CH").format(invoice.sentAt)} gesendet. Nochmals senden?`,
          alreadySent: true,
          sentAt: invoice.sentAt,
        },
        { status: 409 }
      );
    }

    if (!invoice.student.email) {
      return NextResponse.json(
        { error: "Bitte E-Mail-Adresse des Schülers hinterlegen." },
        { status: 400 }
      );
    }

    // Kalender-Vorpruefung — die letzte Stelle, an der sich der August-Fehler
    // noch aufhalten laesst. Danach ist die Mail raus und die Rechnung
    // unveraenderlich. Bewusst ohne "trotzdem senden": der Weg heraus fuehrt
    // ueber "Kalender prüfen".
    const blocking = await calendarPreflight(parseInvoiceSessionIds(invoice.sessionIds));
    if (blocking.length > 0) {
      return NextResponse.json(
        {
          error: preflightBlockMessage(blocking, getPeriodLabel(invoice.month, invoice.year)),
          calendarIssues: blocking.map((i) => ({ key: i.key, reason: i.reason, title: i.title })),
        },
        { status: 409 }
      );
    }

    // Immer die aktuelle Revision versenden, nicht die erste.
    const storagePath = invoiceStoragePath(
      invoice.year,
      invoice.month,
      invoice.studentId,
      invoice.revision
    );
    const { data: fileData, error: downloadError } = await supabase.storage
      .from(INVOICE_BUCKET)
      .download(storagePath);

    if (downloadError || !fileData) {
      return NextResponse.json(
        { error: "PDF nicht gefunden. Bitte zuerst generieren." },
        { status: 404 }
      );
    }

    const pdfBuffer = Buffer.from(await fileData.arrayBuffer());
    const tutor = await getTutorProfile();
    // Email amounts come from the stored invoice so text and attached PDF always match.
    let lessonCount = 0;
    try {
      const ids = JSON.parse(invoice.sessionIds || "[]") as unknown;
      lessonCount = Array.isArray(ids) ? ids.length : 0;
    } catch {
      lessonCount = 0;
    }
    const monthLabel = getPeriodLabel(invoice.month, invoice.year);
    const fileName = storagePath;

    const subject = `Rechnung ${monthLabel} — Nachhilfe ${invoice.student.subject}`;
    const html = `
      <p>Liebe/r ${invoice.student.name},</p>
      <p>anbei findest du die Abrechnung für ${monthLabel}.</p>
      <p>${lessonCount} Lektionen, Total ${formatAmount(invoice.totalCHF)}</p>
      <p>Bei Fragen stehe ich gerne zur Verfügung.</p>
      <p>Beste Gruesse<br/>${tutor.name}</p>
    `;

    await resend.emails.send({
      from: tutor.email || process.env.TUTOR_EMAIL || "onboarding@resend.dev",
      to: invoice.student.email,
      subject,
      html,
      attachments: [{ filename: fileName, content: pdfBuffer }],
    });

    // Die Mail ist raus — ab hier ist die Rechnung ausgeliefert. Zuerst den Stand
    // einfrieren, dann sentAt setzen: bisher wurde nur sentAt geschrieben, und die
    // Rechnung war unveraenderlich, ohne dass irgendwo stand, WAS ausgeliefert
    // wurde. Genau so entstanden die rund 100 Bestandsrechnungen ohne Snapshot.
    const actor = session?.user?.email ?? "system";
    await freezeInvoiceSnapshot(invoiceId, actor, "E-Mail-Versand");

    const updated = await prisma.invoice.update({
      where: { id: invoiceId },
      data: { sentAt: new Date() },
    });

    return NextResponse.json({ success: true, sentTo: invoice.student.email, sentAt: updated.sentAt });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Fehler beim Versand." },
      { status: 500 }
    );
  }
}
