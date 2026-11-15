-- Approved provider quotes are copied from the reviewed application. Existing
-- order pricing snapshots are deliberately left untouched.
ALTER TABLE "public"."ProviderProfile" ADD COLUMN "tierPricing" JSONB;

UPDATE "public"."ProviderProfile" AS profile
SET "tierPricing" = approved."tierPricing"
FROM (
  SELECT DISTINCT ON ("profileId") "profileId", "tierPricing"
  FROM "public"."ProviderApplication"
  WHERE "profileId" IS NOT NULL
    AND "status" = 'approved'
    AND "tierPricing" IS NOT NULL
  ORDER BY "profileId", "version" DESC, "updatedAt" DESC
) AS approved
WHERE profile."id" = approved."profileId"
  AND profile."status" = 'approved'
  AND profile."tierPricing" IS NULL;
