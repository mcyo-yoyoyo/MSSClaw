/**
 * [INPUT]: 读取打开弹窗时的 Skill、版本归档和下载设置。
 * [OUTPUT]: 提供逐版本的下载链接和按钮可见性编辑。
 * [POS]: 从 Skill 更新弹窗保存设置，按目录修订时间检查冲突。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useState, type FormEvent } from 'react';
import { FormField, FormInput } from '@/components/center/CenterFormFields';
import { getCurrentUserName } from '@/domain/currentUser';
import { formatVersion } from '@/domain/formatVersion';
import type { PrototypeSkillSeed, SkillVersionDownloadSetting } from '@/domain/prototype/types';
import { skillDownloadUrl } from '@/domain/skillDownload';
import { skillDownloadVersionRows, versionDownloadSetting } from '@/domain/skillVersionDownloads';
import { useMarketplaceStore } from '@/stores/marketplaceStore';

function initialSettings(skill: PrototypeSkillSeed) {
  return skillDownloadVersionRows(skill).map(row => ({
    ...versionDownloadSetting(skill, row.version),
    version: row.version,
    packageName: row.packageBlob?.name,
  }));
}

export function SkillVersionDownloadPanel({ skill, formId, saving, onSavingChange }: {
  skill: PrototypeSkillSeed;
  formId: string;
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
}) {
  const [baseline, setBaseline] = useState(skill);
  const [entries, setEntries] = useState(() => initialSettings(skill));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const saveSkillNow = useMarketplaceStore(state => state.saveSkillNow);

  const update = (version: string, change: Partial<Pick<SkillVersionDownloadSetting, 'hidden' | 'url'>>) => {
    setEntries(current => current.map(entry => entry.version === version ? { ...entry, ...change } : entry));
    setError('');
    setNotice('');
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const settings: SkillVersionDownloadSetting[] = [];
    for (const entry of entries) {
      const url = entry.url?.trim();
      if (url && !skillDownloadUrl(url)) {
        setError(`请为 ${formatVersion(entry.version)} 填写有效的 HTTP 或 HTTPS 下载链接`);
        return;
      }
      if (entry.hidden || url) {
        settings.push({ version: entry.version, hidden: entry.hidden || undefined, url: url || undefined });
      }
    }

    setError('');
    setNotice('');
    onSavingChange(true);
    try {
      const next = {
        ...baseline,
        versionDownloads: settings.length ? settings : undefined,
        updatedAt: new Date().toISOString(),
        updatedBy: getCurrentUserName() || baseline.updatedBy,
      };
      const result = await saveSkillNow(next, false, baseline.updatedAt);
      if (!result.synced) {
        setError(result.detail === 'catalog_conflict'
          ? '此 Skill 已被更新，请刷新目录后重新打开。'
          : `保存失败，${result.detail || '请检查后端连接后重试'}`);
        return;
      }
      const saved = useMarketplaceStore.getState().skills.find(item => item.id === next.id) ?? next;
      setBaseline(saved);
      setEntries(initialSettings(saved));
      setNotice('版本下载设置已保存');
    } catch {
      setError('保存失败，请检查后端连接后重试');
    } finally {
      onSavingChange(false);
    }
  };

  return (
    <form id={formId} noValidate onSubmit={save} className="space-y-3">
      <p className="text-xs leading-relaxed text-zinc-500">
        设置 Skill 详情页「版本」中的下载按钮。链接留空时使用该版本的归档包。
      </p>
      {entries.map(entry => (
        <fieldset key={entry.version} disabled={saving} className="rounded-xl border border-zinc-200 bg-white px-3 py-3">
          <legend className="px-1 font-mono text-xs font-semibold text-zinc-800">{formatVersion(entry.version)}</legend>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 break-all text-[11px] text-zinc-500">
              {entry.packageName ? `归档包 · ${entry.packageName}` : '暂无归档包'}
            </p>
            <label className="flex items-center gap-1.5 text-[12px] text-zinc-700">
              <input type="checkbox" checked={!entry.hidden} className="accent-zinc-900"
                onChange={event => update(entry.version, { hidden: !event.target.checked })} />
              显示下载按钮
            </label>
          </div>
          <FormField label="下载链接（可选）">
            <FormInput type="url" value={entry.url ?? ''} maxLength={2048} placeholder="https://"
              onChange={event => update(entry.version, { url: event.target.value })} />
          </FormField>
        </fieldset>
      ))}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      {notice && <p role="status" className="text-xs text-emerald-700">{notice}</p>}
    </form>
  );
}
