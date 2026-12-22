BEGIN;
ALTER TABLE "Environment" ADD COLUMN "pushRuntime" TEXT CHECK ("pushRuntime" IN ('static','node'));
ALTER TABLE "Deployment" ADD COLUMN "readyAt" TIMESTAMP(3), ADD COLUMN "checkedAt" TIMESTAMP(3),
  ADD COLUMN "failures" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "rollbackOf" UUID, ADD COLUMN "pushHash" TEXT;
CREATE UNIQUE INDEX "Deployment_environmentId_pushHash_key" ON "Deployment"("environmentId", "pushHash");
DROP INDEX "Deployment_active_environment";
CREATE UNIQUE INDEX "Deployment_candidate" ON "Deployment"("environmentId") WHERE "status" IN ('QUEUED','BUILDING','STARTING');
CREATE UNIQUE INDEX "Deployment_live" ON "Deployment"("environmentId") WHERE "status" = 'RUNNING' AND NOT "stopRequested";
COMMIT;
