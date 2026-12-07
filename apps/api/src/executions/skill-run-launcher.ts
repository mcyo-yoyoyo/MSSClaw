/**
 * [INPUT]: 目录按成员过滤 Skill。对象存储提供不可变的版本包。
 * [OUTPUT]: 校验版本、原生工具支持范围及成员输入后入队。
 * [POS]: 独立运行接口与流式执行入口共用此服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { extname } from 'node:path';
import { z } from 'zod';
import { BlobStoreService } from '../persistence/blob-store.service';
import { PersistenceService, type CatalogViewer } from '../persistence/persistence.service';
import { canAccessMenu } from '../persistence/rbac-store';
import { readSkillPackage } from '../persistence/read-blob';
import { SkillRunService } from '../skill-worker/skill-run.service';
import { executionRoute } from './executor-registry';
import { nativeInputError, requireNativeScriptTool } from '../skill-worker/package';
import { configuredSkillDriver } from '../skill-worker/sandbox-driver';

const CreateRun = z.object({
  skillId: z.string().min(1),
  version: z.string().min(1).optional(),
  task: z.string().trim().max(8000).default(''),
  inputBlobIds: z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(20).default([]),
});

@Injectable()
export class SkillRunLauncher {
  constructor(
    private readonly runs: SkillRunService,
    private readonly blobs: BlobStoreService,
    private readonly persistence: PersistenceService,
  ) {}

  async requireExecutionAccess(user: NonNullable<CatalogViewer>) {
    if (user.platformRole === 'viewer' || !await canAccessMenu(this.runs.prisma, user.platformRole, 'task')) {
      throw new ForbiddenException('menu_forbidden:task');
    }
  }

  async create(body: unknown, user: NonNullable<CatalogViewer>) {
    const parsed = CreateRun.safeParse(body);
    if (!parsed.success) throw new BadRequestException('invalid_skill_run');
    const { skillId, version, task, inputBlobIds } = parsed.data;
    await this.requireExecutionAccess(user);
    const skill = await this.persistence.getCatalogItem('skills', skillId, user);
    if (!skill.published || skill.callable === false) throw new BadRequestException('skill_not_callable');
    const archived = Array.isArray(skill.versions) ? skill.versions : [];
    const isCurrent = !version || version === skill.version;
    const record = archived.find(item => item.version === (version ?? skill.version));
    const selected = isCurrent ? skill : record;
    if (!selected) throw new NotFoundException('skill_version_not_found');
    if ((!isCurrent || record?.status != null) && record?.status !== 'active') {
      throw new BadRequestException('skill_version_not_published');
    }

    const route = executionRoute(selected.executionMode);
    if (route.mode === 'prompt') {
      return { mode: 'prompt', fallback: route.fallback, message: route.fallback ? '脚本执行未启用，回退 prompt' : '使用 prompt 执行' };
    }
    if (route.mode === 'agent' && !task) throw new BadRequestException('agent_task_required');
    const { id, inputs, nativeTool } = await readSkillPackage(this.blobs, route.mode, selected.packageBlob);
    const native = configuredSkillDriver() === 'native';
    if (route.mode === 'script' && native) {
      try { requireNativeScriptTool(nativeTool); }
      catch (error) { throw new BadRequestException((error as Error).message); }
      if (inputBlobIds.length !== 1) throw new BadRequestException('Excel 汇总需要上传一个 .xlsx 文件。');
    }
    if (inputBlobIds.length > inputs.maxCount || new Set(inputBlobIds).size !== inputBlobIds.length) {
      throw new BadRequestException('invalid_input_count');
    }
    const memberId = String(user.id);
    const owned = await this.runs.prisma.skillRunInput.count({ where: { memberId, blobId: { in: inputBlobIds } } });
    if (owned !== inputBlobIds.length) throw new BadRequestException('input_blob_not_owned');
    for (const inputId of inputBlobIds) {
      const { stream, meta } = await this.blobs.get(inputId);
      stream.destroy();
      const extension = extname(meta.name).toLowerCase();
      const error = native && nativeInputError(route.mode, extension, meta.size);
      if (error) throw new BadRequestException(error);
      if (!inputs.extensions.includes(extension)) throw new BadRequestException('input_extension_not_allowed');
    }
    return this.runs.enqueue(memberId, skillId, String(selected.version), { id }, inputBlobIds, route.mode, task);
  }
}
