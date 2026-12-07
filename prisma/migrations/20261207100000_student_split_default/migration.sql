-- CreateTable
CREATE TABLE "StudentSplitDefault" (
    "studentId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "recipientsJson" JSONB,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudentSplitDefault_pkey" PRIMARY KEY ("studentId")
);

-- AddForeignKey
ALTER TABLE "StudentSplitDefault" ADD CONSTRAINT "StudentSplitDefault_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;
