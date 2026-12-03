/**
 * [INPUT]: 读取编辑前后的 Skill 版本和执行包。
 * [OUTPUT]: 提供版本号匹配规则，生成保留原包及运行方式的版本记录。
 * [POS]: Skill 编辑器在保存版本前归档。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { PrototypeSkillSeed, SkillVersionRecord } from './prototype/types';
export const skillVersionKey = (value: string) => value.trim().replace(/^(?:v\s*)+/i, '').toLowerCase();
/** 更新当前包前归档旧包；历史版本号不可重用。 */
export function archiveSkillVersion(previous: PrototypeSkillSeed | undefined, next: PrototypeSkillSeed): SkillVersionRecord[] | undefined {
  const versions = (previous?.versions ?? []).map(row => ({ ...row }));
  const changedPackage = Boolean(next.packageBlob && next.packageBlob.id !== previous?.packageBlob?.id);
  const changedVersion = Boolean(previous && skillVersionKey(previous.version) !== skillVersionKey(next.version));
  const changedMode = previous && (previous.executionMode ?? 'prompt') !== (next.executionMode ?? 'prompt');
  if (changedMode && !changedVersion) throw new Error('调整运行方式后，请填写新的版本号');
  if (!changedPackage && !changedVersion) return previous?.versions;
  if (!skillVersionKey(next.version)) throw new Error('请填写版本号');
  if (previous && changedPackage && !changedVersion) throw new Error('上传新 Skill 包后，请填写新的版本号');
  if (versions.some(row => skillVersionKey(row.version) === skillVersionKey(next.version))) throw new Error('该版本号已存在，请使用新的版本号');
  if (previous) {
    const outgoing = versions.find(row => skillVersionKey(row.version) === skillVersionKey(previous.version));
    if (outgoing) {
      outgoing.packageBlob ??= previous.packageBlob;
      outgoing.executionMode ??= previous.executionMode;
    } else versions.unshift({ version: previous.version, executionMode: previous.executionMode, packageBlob: previous.packageBlob, publishedAt: previous.updatedAt || previous.createdAt, status: 'active' });
  }
  versions.forEach(row => { row.status = 'retired'; });
  versions.unshift({ version: next.version.trim(), executionMode: next.executionMode, packageBlob: next.packageBlob, publishedAt: new Date().toISOString(), status: 'active' });
  return versions;
}
