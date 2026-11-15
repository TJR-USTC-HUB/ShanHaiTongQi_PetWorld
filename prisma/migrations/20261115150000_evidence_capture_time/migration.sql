-- 证据照片的拍摄时间：来自设备时钟、照片 EXIF 或文件修改时间，与服务器接收时间（receivedAt）分开保存，
-- 用于核对“前后图是不同时间拍的”。旧数据保持为空，表示只有服务器接收时间。
ALTER TABLE "public"."EvidenceV13" ADD COLUMN "capturedAt" TIMESTAMP(3);
ALTER TABLE "public"."EvidenceV13" ADD COLUMN "capturedAtSource" TEXT;
