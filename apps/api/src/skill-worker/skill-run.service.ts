/**
 * [INPUT]: Prisma 读写 PostgreSQL 运行表和事件表。
 * [OUTPUT]: 固定任务并入队，分配租约，持久化结果。
 * [POS]: API 和 Worker 共用任务生命周期和成员归属。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type SkillRun } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

export const terminal = (status: string) => ['succeeded', 'failed', 'cancelled', 'timeout'].includes(status);
export function limit(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
@Injectable()
export class SkillRunService {
  constructor(readonly prisma: PrismaService) {}

  async enqueue(memberId: string, skillId: string, skillVersion: string, packageBlob: Prisma.InputJsonValue, inputBlobIds: string[], executionMode: 'script' | 'agent' = 'script', task = '') {
    return this.prisma.$transaction(async (tx) => {
      // 跨 API 进程串行校验同一成员，避免并发入队越过限制。
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`skill-run:${memberId}`}))::text`;
      const active = await tx.skillRun.count({ where: { memberId, status: { in: ['queued', 'running'] } } });
      if (active >= limit('SKILL_RUN_PER_USER_LIMIT', 1)) throw new ConflictException('skill_run_per_user_limit');
      const owned = await tx.skillRunInput.count({ where: { memberId, blobId: { in: inputBlobIds } } });
      if (owned !== inputBlobIds.length) throw new BadRequestException('input_blob_not_owned');
      const run = await tx.skillRun.create({ data: { id: randomUUID(), memberId, skillId, skillVersion, packageBlob, inputBlobIds, executionMode, task } });
      await tx.skillRunEvent.create({ data: { runId: run.id, seq: 1, type: 'status', payload: { status: 'queued' } } });
      return run;
    });
  }
  async owned(id: string, memberId: string) {
    const run = await this.prisma.skillRun.findFirst({ where: { id, memberId } });
    if (!run) throw new NotFoundException('skill_run_not_found');
    return run;
  }
  async events(id: string, memberId: string, afterSeq = 0) {
    await this.owned(id, memberId);
    return this.prisma.skillRunEvent.findMany({ where: { runId: id, seq: { gt: afterSeq } }, orderBy: { seq: 'asc' }, take: 200 });
  }
  async event(runId: string, type: string, payload: Prisma.InputJsonValue) {
    return this.prisma.$transaction(async (tx) => {
      const [run] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM skill_run WHERE id = ${runId} AND status = 'running' AND locked_until > NOW() FOR UPDATE`;
      if (run) return this.appendEvent(tx, runId, type, payload);
    });
  }
  async claim(worker: string): Promise<SkillRun | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(774291840)::text`;
      if (await tx.skillRun.count({ where: { status: 'running' } }) >= limit('SKILL_WORKER_CONCURRENCY', 2)) return null;
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM skill_run WHERE status = 'queued' AND NOT cancel_requested ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1`;
      if (!rows.length) return null;
      return tx.skillRun.update({ where: { id: rows[0].id }, data: { status: 'running', lockedBy: worker, lockedUntil: new Date(Date.now() + 30000), startedAt: new Date(), attempt: { increment: 1 } } });
    });
  }
  async heartbeat(id: string, worker: string) {
    const updated = await this.prisma.skillRun.updateMany({ where: { id, lockedBy: worker, status: 'running', lockedUntil: { gt: new Date() } }, data: { lockedUntil: new Date(Date.now() + 30000) } });
    if (!updated.count) throw new Error('lease_lost');
    return this.prisma.skillRun.findUniqueOrThrow({ where: { id } });
  }
  async recoverExpired(cleanup?: (runId: string) => Promise<void>) {
    const expired = await this.prisma.skillRun.findMany({
      where: { status: 'running', lockedUntil: { lt: new Date() } }, select: { id: true },
    });
    for (const { id } of expired) {
      await this.prisma.$transaction(async tx => {
        // 清理容器期间锁住这一行。其他 Worker 跳过；清理失败留待下次重试。
        const [locked] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM skill_run WHERE id = ${id} AND status = 'running' AND locked_until < NOW()
          FOR UPDATE SKIP LOCKED`;
        if (!locked) return;
        if (cleanup) await cleanup(id);
        const run = await tx.skillRun.findUniqueOrThrow({ where: { id } });
        await this.settle(tx, run, 'failed', 'worker_interrupted');
      }, { timeout: 15000 });
    }
  }

  private async appendEvent(tx: Prisma.TransactionClient, runId: string, type: string, payload: Prisma.InputJsonValue) {
    const last = await tx.skillRunEvent.aggregate({ where: { runId }, _max: { seq: true } });
    return tx.skillRunEvent.create({ data: { runId, seq: (last._max.seq ?? 0) + 1, type, payload } });
  }

  private async settle(tx: Prisma.TransactionClient, run: SkillRun, status: string, error?: string, artifacts?: Prisma.InputJsonValue, answer?: string) {
    const finalStatus = run.cancelRequested ? 'cancelled' : status;
    const finalError = run.cancelRequested ? 'cancelled' : error;
    const result = finalStatus === 'succeeded' ? { artifacts, answer } : { artifacts: [], answer: null };
    await tx.skillRun.update({
      where: { id: run.id },
      data: { status: finalStatus, error: finalError, ...result, finishedAt: new Date(), lockedUntil: null, lockedBy: null },
    });
    await this.appendEvent(tx, run.id, 'status', {
      status: finalStatus,
      ...(finalError ? { error: finalError } : {}),
      ...(result.answer ? { answer: result.answer } : {}),
    });
  }

  async finish(id: string, status: string, error?: string, artifacts?: Prisma.InputJsonValue, worker?: string, expired = false, answer?: string) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM skill_run WHERE id = ${id} FOR UPDATE`;
      const run = await tx.skillRun.findUniqueOrThrow({ where: { id } });
      if (terminal(run.status) || (worker && run.lockedBy !== worker)) return run.status;
      const leaseExpired = run.lockedUntil != null && run.lockedUntil <= new Date();
      if (expired !== leaseExpired) return run.status;
      await this.settle(tx, run, status, error, artifacts, answer);
      return run.cancelRequested ? 'cancelled' : status;
    });
  }

  async cancel(id: string, memberId: string) {
    return this.prisma.$transaction(async tx => {
      const [run] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status FROM skill_run WHERE id = ${id} AND member_id = ${memberId} FOR UPDATE`;
      if (!run) throw new NotFoundException('skill_run_not_found');
      if (!terminal(run.status)) {
        const cancelled = await tx.skillRun.update({ where: { id }, data: { cancelRequested: true } });
        if (run.status === 'queued') await this.settle(tx, cancelled, 'cancelled');
      }
      return tx.skillRun.findUniqueOrThrow({ where: { id } });
    });
  }
}
