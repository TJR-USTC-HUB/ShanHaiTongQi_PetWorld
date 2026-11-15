-- A provider can have historical versions, but only one submitted application
-- may be under review at a time.
CREATE UNIQUE INDEX "ProviderApplication_one_pending_per_applicant"
  ON "public"."ProviderApplication"("applicantId")
  WHERE "status" = 'pending';
