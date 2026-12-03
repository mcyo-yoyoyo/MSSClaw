/**
 * [INPUT]: 接收同一事务内的新旧 Skill 快照和成员身份。
 * [OUTPUT]: 拦截未经授权的执行配置、版本下载设置和访问范围变更。
 * [POS]: 完整快照写入沿用目录单项写入的 Skill 编辑权限。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import { prepareAssets } from './asset-catalog';
import type { OperationActor } from './operation-log';
import { canAccessMenu } from './rbac-store';

type Snapshot = Record<string, unknown>;
function executionConfig(skill?: Snapshot) {
  if (!skill) return null;
  const versions: Snapshot[] = Array.isArray(skill.versions) ? skill.versions : [];
  const executable = (row: Snapshot) => row.executionMode === 'agent' || row.executionMode === 'script';
  if (!executable(skill) && !versions.some(executable)) return null;
  const run = (row: Snapshot) => ({
    version: row.version, mode: row.executionMode, packageId: (row.packageBlob as { id?: string } | null)?.id,
    status: row.status,
  });
  return {
    ...run(skill), versions: versions.map(run), published: skill.published, callable: skill.callable !== false,
    visibility: skill.visibility, publisher: skill.publisherUserId,
    regions: skill.ownerRegionIds, domains: skill.ownerDeptIds,
  };
}

export async function assertSkillSnapshotAccess(
  tx: Prisma.TransactionClient, previous: Snapshot[], next: unknown[], actor?: OperationActor,
) {
  const before = new Map(previous.map(skill => [String(skill.id), skill]));
  // 使用目录持久层归一化的字段判定权限，兼容旧单区域字段和省略的默认值。
  const after = new Map(prepareAssets('skill', next).map(item => [item.id, JSON.parse(item.canonical).asset as Snapshot]));
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(id), updated = after.get(id);
    const downloadsChanged = !isDeepStrictEqual(old?.versionDownloads ?? [], updated?.versionDownloads ?? []);
    if (!downloadsChanged && isDeepStrictEqual(executionConfig(old), executionConfig(updated))) continue;
    const ownedDraft = (row?: Snapshot) => !row || (row.published === false && row.publisherUserId === actor?.id);
    if (!downloadsChanged && actor?.id && actor.role && actor.role !== 'viewer' && ownedDraft(old) && ownedDraft(updated) &&
        await canAccessMenu(tx, actor.role, 'market-projects')) continue;
    if (actor?.role && await canAccessMenu(tx, actor.role, 'skills', true)) return;
    throw new ForbiddenException('menu_forbidden:skills:edit');
  }
}
