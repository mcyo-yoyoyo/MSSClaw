-- 既有运行全部由脚本 Worker 领取。
ALTER TABLE "skill_run"
  ADD COLUMN "execution_mode" TEXT NOT NULL DEFAULT 'script' CHECK ("execution_mode" IN ('script', 'agent')),
  ADD COLUMN "task" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "answer" TEXT;
