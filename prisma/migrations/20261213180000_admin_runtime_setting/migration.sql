-- AdminRuntimeSetting: runtime toggles (demo-pass). Drop this table when removing demo-runtime.
CREATE TABLE IF NOT EXISTS "AdminRuntimeSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminRuntimeSetting_pkey" PRIMARY KEY ("key")
);
