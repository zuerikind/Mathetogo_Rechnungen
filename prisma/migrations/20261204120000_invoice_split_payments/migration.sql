-- DropIndex
DROP INDEX "Invoice_studentId_month_year_key";

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "issuedAt" TIMESTAMP(3),
ADD COLUMN     "recipientJson" JSONB,
ADD COLUMN     "replacedBySplitId" TEXT,
ADD COLUMN     "splitId" TEXT,
ADD COLUMN     "splitPart" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "InvoiceSplit" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "totalCHF" DECIMAL(10,2) NOT NULL,
    "documentJson" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceSplit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoicePayment" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "paidOn" DATE NOT NULL,
    "amountCHF" DECIMAL(10,2) NOT NULL,
    "method" TEXT NOT NULL,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversedOn" DATE,
    "reversedAt" TIMESTAMP(3),
    "reverseReason" TEXT,

    CONSTRAINT "InvoicePayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InvoiceSplit_studentId_year_month_idx" ON "InvoiceSplit"("studentId", "year", "month");

-- CreateIndex
CREATE INDEX "InvoicePayment_invoiceId_idx" ON "InvoicePayment"("invoiceId");

-- CreateIndex
CREATE INDEX "Invoice_splitId_idx" ON "Invoice"("splitId");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_studentId_month_year_splitPart_key" ON "Invoice"("studentId", "month", "year", "splitPart");

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_splitId_fkey" FOREIGN KEY ("splitId") REFERENCES "InvoiceSplit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePayment" ADD CONSTRAINT "InvoicePayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Wie die uebrigen Geschaeftsdaten nur ueber den Server erreichbar, nicht ueber die Supabase-API.
ALTER TABLE "InvoiceSplit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InvoicePayment" ENABLE ROW LEVEL SECURITY;
