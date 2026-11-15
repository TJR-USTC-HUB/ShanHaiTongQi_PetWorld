-- 服务地址支持全国乃至全球：国家、省、市、区，加上可选的经纬度（来自手机定位，或按所选城市/国家的中心点估算）。
-- 旧数据都是北京市的区，保持原样并补上国家和省。
ALTER TABLE "public"."ServiceAddress" ADD COLUMN "country" TEXT NOT NULL DEFAULT '中国';
ALTER TABLE "public"."ServiceAddress" ADD COLUMN "province" TEXT;
ALTER TABLE "public"."ServiceAddress" ADD COLUMN "latitude" DOUBLE PRECISION;
ALTER TABLE "public"."ServiceAddress" ADD COLUMN "longitude" DOUBLE PRECISION;
ALTER TABLE "public"."ServiceAddress" ADD COLUMN "locationSource" TEXT;
UPDATE "public"."ServiceAddress" SET "province" = '北京市' WHERE "province" IS NULL;
