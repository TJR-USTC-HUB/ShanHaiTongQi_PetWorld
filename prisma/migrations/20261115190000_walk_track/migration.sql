-- 遛狗任务的实时定位点（宠托师手机上报，用于核对时长、累计距离和速度）。
CREATE TABLE "public"."VisitTrackPointV13" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "visitId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "accuracyM" DOUBLE PRECISION,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "demo" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "VisitTrackPointV13_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VisitTrackPointV13_taskId_recordedAt_idx" ON "public"."VisitTrackPointV13"("taskId", "recordedAt");
CREATE INDEX "VisitTrackPointV13_orderId_visitId_idx" ON "public"."VisitTrackPointV13"("orderId", "visitId");

ALTER TABLE "public"."VisitTrackPointV13" ADD CONSTRAINT "VisitTrackPointV13_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "public"."TaskV13"("id") ON DELETE CASCADE ON UPDATE CASCADE;
