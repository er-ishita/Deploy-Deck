-- AlterTable
ALTER TABLE "Deployment" ADD COLUMN     "branch" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "buildLog" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "port" INTEGER,
ADD COLUMN     "runtime" TEXT NOT NULL DEFAULT 'static',
ADD COLUMN     "runtimeLog" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "source" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "stopRequested" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "DeploymentSecret" (
    "deploymentId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "ciphertext" BYTEA NOT NULL,

    CONSTRAINT "DeploymentSecret_pkey" PRIMARY KEY ("deploymentId","key")
);

-- CreateIndex
CREATE INDEX "Deployment_status_createdAt_idx" ON "Deployment"("status", "createdAt");

CREATE UNIQUE INDEX "Deployment_active_environment" ON "Deployment"("environmentId")
WHERE "status" IN ('QUEUED', 'BUILDING', 'STARTING', 'RUNNING');

-- AddForeignKey
ALTER TABLE "DeploymentSecret" ADD CONSTRAINT "DeploymentSecret_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "Deployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
