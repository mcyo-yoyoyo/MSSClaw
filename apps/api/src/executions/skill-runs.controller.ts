/**
 * [INPUT]: 成员会话、SkillRunService 与私有文件存储。
 * [OUTPUT]: 提供入队、状态、事件、取消和产物下载接口。
 * [POS]: 成员访问运行数据的 HTTP 边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SkillRunLauncher } from './skill-run-launcher';
import { BadRequestException, Body, Controller, Get, Headers, NotFoundException, Param, Post, Query, Res, UnauthorizedException } from '@nestjs/common';
import type { Response } from 'express';
import type { SkillRun } from '@prisma/client';
import { z } from 'zod';
import { pipeline } from 'stream';
import { PlatformDocsService } from '../persistence/platform-docs.service';
import { BlobStoreService } from '../persistence/blob-store.service';
import { SkillRunService } from '../skill-worker/skill-run.service';

const MAX_INPUT_BYTES = 20 * 1024 * 1024;
const UploadInput = z.object({
  name: z.string().trim().min(1).max(240).regex(/^[^/\\\u0000-\u001f]+$/),
  mimeType: z.string().max(255).optional(),
  dataBase64: z.string().min(4).max(4 * Math.ceil(MAX_INPUT_BYTES / 3)).base64()
    .refine(value => Buffer.byteLength(value, 'base64') <= MAX_INPUT_BYTES),
});

// 历史行的 packageBlob 可能带上传者的删除凭证。
function publicRun(run: SkillRun) {
  const { id, skillId, skillVersion, executionMode, task, answer, status, error, artifacts,
    cancelRequested, createdAt, startedAt, finishedAt } = run;
  return { id, skillId, skillVersion, executionMode, task, answer, status, error, artifacts,
    cancelRequested, createdAt, startedAt, finishedAt };
}

@Controller('skill-runs')
export class SkillRunsController {
  constructor(private readonly runs: SkillRunService, private readonly docs: PlatformDocsService, private readonly blobs: BlobStoreService, private readonly launcher: SkillRunLauncher) {}
  private async user(auth?: string, alternate?: string) {
    const token = auth?.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : alternate;
    const session = await this.docs.me(token);
    if (!session.ok) throw new UnauthorizedException('platform_docs_login_required');
    return session.user;
  }
  @Post('inputs')
  async upload(@Body() body: unknown, @Headers('authorization') auth?: string, @Headers('x-session-token') alternate?: string) {
    const user = await this.user(auth, alternate);
    await this.launcher.requireExecutionAccess(user);
    const parsed = UploadInput.safeParse(body);
    if (!parsed.success) throw new BadRequestException('invalid_input_upload');
    const blob = await this.blobs.putBase64({ ...parsed.data, privateOwner: String(user.id) });
    try {
      await this.runs.prisma.skillRunInput.create({ data: { blobId: blob.id, memberId: String(user.id) } });
    } catch (error) {
      await this.blobs.delete(blob.id, blob.deleteToken);
      throw error;
    }
    return { id: blob.id, name: blob.name };
  }
  @Post()
  async create(@Body() body: unknown, @Headers('authorization') auth?: string, @Headers('x-session-token') alternate?: string) {
    const user = await this.user(auth, alternate);
    const result = await this.launcher.create(body, user);
    return 'id' in result ? publicRun(result) : result;
  }
  @Get(':id')
  async get(@Param('id') id: string, @Headers('authorization') auth?: string, @Headers('x-session-token') alternate?: string) {
    return publicRun(await this.runs.owned(id, String((await this.user(auth, alternate)).id)));
  }
  @Get(':id/events')
  async events(@Param('id') id: string, @Query('afterSeq') after: string | undefined, @Headers('authorization') auth?: string, @Headers('x-session-token') alternate?: string) {
    const seq = Number(after ?? 0);
    if (!Number.isSafeInteger(seq) || seq < 0) throw new BadRequestException('invalid_after_seq');
    return this.runs.events(id, String((await this.user(auth, alternate)).id), seq);
  }
  @Post(':id/cancel')
  async cancel(@Param('id') id: string, @Headers('authorization') auth?: string, @Headers('x-session-token') alternate?: string) {
    return publicRun(await this.runs.cancel(id, String((await this.user(auth, alternate)).id)));
  }
  @Get(':id/artifacts/:blobId')
  async download(@Param('id') id: string, @Param('blobId') blobId: string, @Res() res: Response, @Headers('authorization') auth?: string, @Headers('x-session-token') alternate?: string) {
    const run = await this.runs.owned(id, String((await this.user(auth, alternate)).id));
    if (run.status !== 'succeeded' || !Array.isArray(run.artifacts) || !run.artifacts.some((a) => a && typeof a === 'object' && !Array.isArray(a) && a.id === blobId)) throw new NotFoundException('artifact_not_found');
    const blob = await this.blobs.get(blobId);
    res.setHeader('Content-Type', blob.meta.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(blob.meta.name)}`);
    pipeline(blob.stream, res, () => undefined);
  }
}
