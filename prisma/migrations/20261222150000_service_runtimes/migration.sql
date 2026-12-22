ALTER TABLE "Environment" DROP CONSTRAINT "Environment_pushRuntime_check",
  ADD CONSTRAINT "Environment_pushRuntime_check" CHECK ("pushRuntime" IN ('static','node','vite','fastapi','fullstack'));
