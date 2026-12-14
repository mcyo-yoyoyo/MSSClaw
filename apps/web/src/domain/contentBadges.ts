/**
 * [INPUT]: 依赖 scenarioCapabilities 的场景发布日期与 prototype/types 的附件和技能包引用类型。
 * [OUTPUT]: 导出 isNewAsset、isNewSkillCard、hasSkillContentFilesUpdated、resolveSkillContentUpdatedAt、skillCreatedMonthKey 及演示打标助手。
 * [POS]: 门户资产 NEW 标签与 Skill 月度新增统计口径的唯一规则模块，供货架卡片、编辑弹窗、审批入库与运营看板调用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { PortalCasePreviewFile } from '@/domain/prototype/portalContent';
import type { UploadedPackageRef } from '@/domain/prototype/types';
import {
  SCENARIO_PUBLISHED_AT,
  isDiscoverScenarioId,
} from '@/domain/scenarioCapabilities';

const NEW_ASSET_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

function isWithinNewWindow(value: string | undefined, now: number): boolean {
  const timestamp = Date.parse(value ?? '');
  return timestamp <= now && timestamp >= now - NEW_ASSET_WINDOW_MS;
}

export function isNewAsset(
  asset: { createdAt?: string; contentUpdatedAt?: string; updatedAt?: string },
  now = Date.now(),
): boolean {
  return [asset.createdAt, asset.contentUpdatedAt, asset.updatedAt].some((value) =>
    isWithinNewWindow(value, now),
  );
}

/**
 * Skill 卡片的 NEW 标签只认创建时间（createdAt）与技能包/案例附件更新时间（contentUpdatedAt），
 * 修改基础元数据产生的 updatedAt 不触发 NEW。
 */
export function isNewSkillCard(
  asset: { createdAt?: string; contentUpdatedAt?: string },
  now = Date.now(),
): boolean {
  return [asset.createdAt, asset.contentUpdatedAt].some((value) => isWithinNewWindow(value, now));
}

interface SkillContentFilesSnapshot {
  packageBlob?: UploadedPackageRef;
  caseAttachments?: PortalCasePreviewFile[];
  contentUpdatedAt?: string;
}

function packageFingerprint(blob: UploadedPackageRef | undefined): string | null {
  if (!blob) return null;
  const key = [
    blob.id ?? '',
    blob.url ?? '',
    blob.name ?? '',
    blob.size ?? '',
    blob.uploadedAt ?? '',
  ].join('|');
  return key.replace(/\|/g, '') ? key : null;
}

function caseAttachmentFingerprint(file: PortalCasePreviewFile): string {
  return [
    file.blobId ?? '',
    file.url ?? '',
    file.name ?? '',
    file.size ?? '',
  ].join('|');
}

/** 仅当技能包被新上传/替换，或案例附件列表中新增/替换了文件时返回 true。 */
export function hasSkillContentFilesUpdated(
  previous: SkillContentFilesSnapshot | undefined,
  next: SkillContentFilesSnapshot,
): boolean {
  const nextPkg = packageFingerprint(next.packageBlob);
  const prevPkg = packageFingerprint(previous?.packageBlob);
  if (nextPkg && nextPkg !== prevPkg) return true;

  const nextAttachments = next.caseAttachments ?? [];
  if (!nextAttachments.length) return false;
  const prevSet = new Set((previous?.caseAttachments ?? []).map(caseAttachmentFingerprint));
  return nextAttachments.some((file) => !prevSet.has(caseAttachmentFingerprint(file)));
}

/** 计算保存 Skill 后应落库的 contentUpdatedAt：只有技能包或案例文件变化时才刷新，其余修改保留原值。 */
export function resolveSkillContentUpdatedAt(
  previous: SkillContentFilesSnapshot | undefined,
  next: SkillContentFilesSnapshot,
  nowIso: string,
): string | undefined {
  if (hasSkillContentFilesUpdated(previous, next)) return nowIso;
  return previous?.contentUpdatedAt;
}

/** Skill 本月新增统计严格按 createdAt 提取 YYYY-MM，不回退到 updatedAt。 */
export function skillCreatedMonthKey(skill: { createdAt?: string }): string | null {
  const raw = skill.createdAt;
  if (!raw || raw === '—') return null;
  const match = String(raw).match(/^(\d{4}-\d{2})/);
  return match?.[1] ?? null;
}

/** 推荐专家 · 运营打标 New（演示种子） */
export const NEW_AGENT_IDS = [
  'agent-price-monitor',
  'agent-launch-sentiment',
  'agent-hr-resume',
  'agent-retail-coach',
  'agent-data-analysis',
] as const;

const NEW_AGENT_SET = new Set<string>(NEW_AGENT_IDS);

/** 推荐技能 · 运营打标 New（演示种子） */
export const NEW_SKILL_IDS = [
  'skill-review-collect',
  'skill-review-translate',
  'skill-price-monitor',
  'skill-resume-screen',
  'skill-retail-coach',
] as const;

const NEW_SKILL_SET = new Set<string>(NEW_SKILL_IDS);

/** 场景发布后多少天内视为 New */
const SCENARIO_NEW_WINDOW_DAYS = 5;

export function isNewAgent(agentId: string): boolean {
  return NEW_AGENT_SET.has(agentId);
}

export function isNewSkill(skillId: string): boolean {
  return NEW_SKILL_SET.has(skillId);
}

export function isNewScenario(scenarioId: string, now = new Date()): boolean {
  if (!isDiscoverScenarioId(scenarioId)) return false;
  const published = new Date(`${SCENARIO_PUBLISHED_AT[scenarioId]}T00:00:00`);
  if (Number.isNaN(published.getTime())) return false;
  const days = (now.getTime() - published.getTime()) / (24 * 60 * 60 * 1000);
  return days >= 0 && days <= SCENARIO_NEW_WINDOW_DAYS;
}
