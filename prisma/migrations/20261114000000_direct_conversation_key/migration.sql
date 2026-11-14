-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "directKey" TEXT,
ADD COLUMN     "directUserHigh" TEXT,
ADD COLUMN     "directUserLow" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_directKey_key" ON "Conversation"("directKey");

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_directUserLow_directUserHigh_key" ON "Conversation"("directUserLow", "directUserHigh");

