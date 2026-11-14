UPDATE "ServiceRequest"
SET "type" = 'CAT_HOME_VISIT'
WHERE "type" IN ('home_feeding', 'boarding');
