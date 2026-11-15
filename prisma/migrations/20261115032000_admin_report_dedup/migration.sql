CREATE UNIQUE INDEX "ProviderDocument_applicantId_sha256_key"
  ON "public"."ProviderDocument"("applicantId", "sha256");
