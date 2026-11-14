ALTER TYPE "ServiceRequestType" ADD VALUE IF NOT EXISTS 'CAT_HOME_VISIT';

UPDATE "ProviderProfile"
SET "serviceTypes" = ARRAY['CAT_HOME_VISIT']::TEXT[]
WHERE "serviceTypes" && ARRAY['home_feeding', 'boarding']::TEXT[];

UPDATE "ProviderApplication"
SET "serviceTypes" = ARRAY['CAT_HOME_VISIT']::TEXT[]
WHERE "serviceTypes" && ARRAY['home_feeding', 'boarding']::TEXT[];

-- ServiceRequest rows are normalized in the following migration. PostgreSQL
-- cannot use a newly-added enum value until the ALTER TYPE transaction commits.
