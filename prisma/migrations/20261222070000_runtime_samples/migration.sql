ALTER TABLE "Deployment"
  ADD COLUMN "sampledAt" TIMESTAMP(3),
  ADD COLUMN "cpuPercent" DOUBLE PRECISION CHECK ("cpuPercent" >= 0),
  ADD COLUMN "memoryMiB" DOUBLE PRECISION CHECK ("memoryMiB" >= 0);
