/**
 * [INPUT]: 使用服务端配置连接数据库、对象存储和沙箱。
 * [OUTPUT]: 启动独立的租约领取循环，退出时中断执行。
 * [POS]: CLI 从此处启动 Skill Worker 进程。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import 'reflect-metadata';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Logger, Module } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { PrismaModule } from '../prisma/prisma.module';
import { BlobStoreService } from '../persistence/blob-store.service';
import { SkillRunService, limit } from './skill-run.service';
import { cleanRunDirectory, SkillWorker } from './skill-worker';
import { createSandboxDriver } from './sandbox-driver';

@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: resolve(__dirname, '../../.env') }), PrismaModule], providers: [BlobStoreService, SkillRunService] })
class SkillWorkerModule {}
async function main() {
  const driver = createSandboxDriver();
  const app = await NestFactory.createApplicationContext(SkillWorkerModule);
  const runs = app.get(SkillRunService);
  const shutdown = new AbortController();
  process.once('SIGTERM', () => shutdown.abort()); process.once('SIGINT', () => shutdown.abort());
  const workerId = randomUUID();
  const worker = new SkillWorker(runs, app.get(BlobStoreService), driver, workerId);
  const logger = new Logger('SkillWorker');
  let recovery: Promise<void> | undefined;
  const recover = () => {
    if (!recovery && !shutdown.signal.aborted) {
      recovery = runs.recoverExpired(async (id) => {
        await driver.cleanup?.(id);
        await cleanRunDirectory(id);
      })
        .catch(() => { logger.warn('清理过期 Skill 运行失败，将在下一轮重试'); })
        .finally(() => { recovery = undefined; });
    }
    return recovery;
  };
  const sweep = setInterval(recover, 10000);
  try {
    await recover();
    await Promise.all(Array.from({ length: limit('SKILL_WORKER_CONCURRENCY', 2) }, async () => {
      while (!shutdown.signal.aborted) {
        const run = await runs.claim(workerId);
        if (run) await worker.execute(run, shutdown.signal);
        else await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }));
  } finally {
    shutdown.abort();
    clearInterval(sweep);
    await recovery;
    await app.close();
  }
}
void main().catch((error) => { console.error(error instanceof Error ? error.message : 'worker_start_failed'); process.exitCode = 1; });
