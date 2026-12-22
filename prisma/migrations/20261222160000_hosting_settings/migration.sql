ALTER TABLE "Environment" ADD COLUMN "backendUrl" TEXT, ADD COLUMN "customDomain" TEXT,
  ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'local' CHECK ("provider" IN ('local','s3','firebase','railway','render')),
  ADD COLUMN "destination" TEXT;
ALTER TABLE "Deployment" ADD COLUMN "backendUrl" TEXT;
