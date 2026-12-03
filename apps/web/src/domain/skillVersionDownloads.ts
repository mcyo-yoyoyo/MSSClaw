/**
 * [INPUT]: Skill 当前版本、版本归档和按版本保存的下载设置。
 * [OUTPUT]: 提供前后台使用的版本行和单个版本的下载设置。
 * [POS]: 后台配置与集市详情共用版本匹配规则。当前原包只归属于当前版本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { skillVersionKey } from './skillVersionArchive.ts';
import type { PrototypeSkillSeed, SkillVersionRecord } from './prototype/types';

export function versionDownloadSetting(skill: Pick<PrototypeSkillSeed, 'versionDownloads'>, version: string) {
  const key = skillVersionKey(version);
  return skill.versionDownloads?.find(setting => skillVersionKey(setting.version) === key);
}

export function skillDownloadVersionRows(
  skill: Pick<PrototypeSkillSeed, 'version' | 'versions' | 'packageBlob' | 'updatedAt' | 'createdAt'>,
): SkillVersionRecord[] {
  const currentVersion = skill.version?.trim() || '1.0.0';
  const currentKey = skillVersionKey(currentVersion);
  const rows = new Map<string, SkillVersionRecord>();
  for (const row of skill.versions ?? []) {
    const key = skillVersionKey(row.version);
    if (!key || rows.has(key)) continue;
    rows.set(key, row);
  }
  const current = rows.get(currentKey);
  if (!current) {
    return [{
      version: currentVersion,
      notes: '当前线上版本',
      status: 'active',
      publishedAt: skill.updatedAt || skill.createdAt,
      packageBlob: skill.packageBlob,
    }, ...rows.values()];
  }
  if (!current.packageBlob && current.status !== 'retired' && skill.packageBlob) {
    rows.set(currentKey, { ...current, packageBlob: skill.packageBlob });
  }
  return [...rows.values()];
}
