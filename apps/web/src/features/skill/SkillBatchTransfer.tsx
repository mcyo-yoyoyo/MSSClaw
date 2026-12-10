/**
 * [INPUT]: 读取 Excel 明细表、全量导出目录、当前成员可编辑目录和逐条保存接口。
 * [OUTPUT]: 导出 SkillBatchTransfer，提供虚线文件投放区、模板下载、差异预览及字段保存。
 * [POS]: 后台 Skill 管理页的批量导入入口。按全量目录去重匹配，超出组织范围的改动在预览阶段拦截。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useRef, useState, type DragEvent } from 'react';
import {
  CatalogConflictError,
  createSkillFromSheetApi,
  fetchSkillCatalogApi,
  fetchSkillExportApi,
  saveSkillSheetUpdate,
} from '@/api/persistenceApi';
import { CenterModal } from '@/components/center/CenterShell';
import { getCurrentOrgAffiliation, getCurrentPlatformRole, isSystemAdmin } from '@/domain/currentUser';
import { formatPackageSize, PACKAGE_UPLOAD_MAX_BYTES, PACKAGE_UPLOAD_MAX_LABEL } from '@/domain/packageUpload';
import { getVisibleHomeDepts, getVisibleHomeRegions } from '@/domain/rolePerspective';
import { skillSheetMetadata } from '@/domain/skillSheetColumns';
import {
  downloadSkillSheetTemplate,
  parseSkillSheet,
  planSkillSheetRow,
  skillSheetUpdatePatch,
  type SkillSheetPlan,
  type SkillSheetRow,
} from '@/domain/skillSheetImport';
import { cn } from '@/lib/utils';
import { useMarketplaceStore } from '@/stores/marketplaceStore';

type Preview = { row: SkillSheetRow; plan: SkillSheetPlan };
type SelectedFileMeta = { name: string; size: number };

const actionLabel = { create: '新增草稿', update: '更新', unchanged: '无变化', invalid: '无法导入' } as const;
const actionBadgeClass = {
  create: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80',
  update: 'bg-sky-50 text-sky-700 ring-1 ring-sky-200/80',
  unchanged: 'bg-zinc-100 text-zinc-500',
  invalid: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200/80',
} as const;
const buttonClass = 'rounded-xl border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-40';

export function SkillBatchTransfer() {
  const picker = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<SelectedFileMeta | null>(null);
  const [previewRows, setPreviewRows] = useState<Preview[]>([]);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [results, setResults] = useState<Record<number, { ok: boolean; label: string }>>({});

  const busy = Boolean(progress);
  const pending = previewRows.filter(({ row, plan }) =>
    (plan.action === 'create' || plan.action === 'update') && !results[row.row]?.ok);
  const createCount = previewRows.filter(({ plan }) => plan.action === 'create').length;
  const updateCount = previewRows.filter(({ plan }) => plan.action === 'update').length;
  const unchangedCount = previewRows.filter(({ plan }) => plan.action === 'unchanged').length;
  const invalidCount = previewRows.filter(({ plan }) => plan.action === 'invalid').length;
  const savedCount = Object.values(results).filter(item => item.ok).length;

  function resetPreview() {
    setSelectedFile(null);
    setPreviewRows([]);
    setResults({});
    setError('');
  }

  async function preview(file: File) {
    setSelectedFile(null);
    setPreviewRows([]);
    setResults({});
    setError('');
    setProgress('正在比对 Excel 与现有 Skill…');
    try {
      if (file.size > PACKAGE_UPLOAD_MAX_BYTES) {
        throw new Error(`Excel 文件超过 ${PACKAGE_UPLOAD_MAX_LABEL} 上限`);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const [rows, exported, editableSkills] = await Promise.all([
        parseSkillSheet(bytes),
        fetchSkillExportApi(),
        fetchSkillCatalogApi(),
      ]);
      const editableIds = new Set(editableSkills.map(skill => skill.id));
      setSelectedFile({ name: file.name, size: file.size });
      setPreviewRows(rows.map(row => ({
        row,
        plan: planSkillSheetRow(row, exported.skills, { editableIds }),
      })));
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取 Excel 失败');
    } finally {
      setProgress('');
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    const file = event.dataTransfer.files?.[0];
    if (file) void preview(file);
  }

  async function importRows() {
    for (const { row, plan } of pending) {
      if (!plan.skill) continue;
      setProgress(`正在保存第 ${row.row} 行：${row.name}`);
      try {
        const skill = plan.skill;
        const role = getCurrentPlatformRole();
        if (!isSystemAdmin(role)) {
          const org = getCurrentOrgAffiliation();
          const depts = getVisibleHomeDepts(org, role);
          const regions = getVisibleHomeRegions(org, role);
          for (const item of [plan.existing, skill]) {
            if (!item) continue;
            if (item.ownerDeptIds?.some(id => !depts.includes(id))) throw new Error('应用领域超出当前组织范围');
            if (item.ownerRegionIds?.some(id => !regions.includes(id)) || (item.ownerRegionId && !regions.includes(item.ownerRegionId))) {
              throw new Error('应用区域超出当前组织范围');
            }
          }
        }
        const item = plan.action === 'create'
          ? await createSkillFromSheetApi(skill)
          : await saveSkillSheetUpdate(skill.id, skillSheetUpdatePatch(plan), plan.existing?.updatedAt);

        useMarketplaceStore.setState(state => ({
          skills: state.skills.some(entry => entry.id === item.id)
            ? state.skills.map(entry => entry.id === item.id ? item : entry)
            : [item, ...state.skills],
        }));
        setResults(prev => ({
          ...prev,
          [row.row]: { ok: true, label: plan.action === 'create' ? '已新增' : '已更新' },
        }));
      } catch (e) {
        const label = e instanceof CatalogConflictError
          ? '目录已变化，请重新选择 Excel 比对'
          : e instanceof Error ? e.message : '保存失败';
        setResults(prev => ({ ...prev, [row.row]: { ok: false, label: `失败：${label}` } }));
      }
    }
    setProgress('');
  }

  return <>
    <input
      ref={picker}
      hidden
      type="file"
      accept=".xls,.xlsx"
      onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void preview(file);
      }}
    />
    <button
      type="button"
      className="rounded-xl border border-black/8 px-4 py-2 text-[12px] font-medium transition hover:bg-black/[0.03] disabled:opacity-40"
      disabled={busy}
      onClick={() => setOpen(true)}
    >
      <i className="fa-solid fa-file-import mr-1 text-[10px] text-zinc-400" />
      批量导入
    </button>

    <CenterModal
      open={open}
      title="批量导入 Skill"
      size={previewRows.length > 0 ? 'xl' : 'lg'}
      fitContent
      onClose={() => { if (!busy) setOpen(false); }}
      actions={
        <div className="flex w-full items-center justify-between gap-3">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50"
            onClick={() => downloadSkillSheetTemplate()}
          >
            <i className="fa-solid fa-download text-[10px] text-zinc-400" />
            下载导入模板 (.xlsx)
          </button>
          <div className="flex items-center gap-2">
            <button type="button" className={buttonClass} disabled={busy} onClick={() => setOpen(false)}>
              关闭
            </button>
            <button
              type="button"
              className="rounded-xl bg-zinc-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-40"
              disabled={busy || !pending.length}
              onClick={() => void importRows()}
            >
              {Object.values(results).some(r => !r.ok) ? '重试失败项' : '确认导入'}
            </button>
          </div>
        </div>
      }
    >
      <div className={cn('space-y-4', previewRows.length > 0 && 'p-5')}>
        {/* 居中极细虚线文件投放区 */}
        {!selectedFile ? (
          <div
            role="button"
            tabIndex={0}
            aria-label="拖放 Excel 明细表到此处，或点击选择文件"
            onDragOver={event => {
              event.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => { if (!busy) picker.current?.click(); }}
            onKeyDown={event => {
              if (!busy && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                picker.current?.click();
              }
            }}
            className={cn(
              'flex w-full cursor-pointer flex-col items-center justify-center rounded-2xl border-[1.25px] border-dashed px-6 py-8 text-center transition',
              dragging
                ? 'border-zinc-900 bg-zinc-50'
                : 'border-zinc-300/90 bg-white hover:border-zinc-400 hover:bg-zinc-50/50',
              busy && 'pointer-events-none opacity-60',
            )}
          >
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-200/90 bg-zinc-50 text-zinc-700 shadow-2xs">
              <i className="fa-solid fa-arrow-up-from-bracket text-[14px]" />
            </div>
            <p className="text-[13px] font-medium text-zinc-800">
              拖放 Excel 明细表到此处，或{' '}
              <span className="underline decoration-zinc-400 underline-offset-4 hover:decoration-zinc-900">
                点击浏览
              </span>
            </p>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              支持 .xlsx、.xls（可使用导出清单中的 Skill明细表.xlsx）· 最大 {PACKAGE_UPLOAD_MAX_LABEL}
            </p>
          </div>
        ) : (
          <div
            onDragOver={event => {
              event.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            className={cn(
              'flex flex-wrap items-center justify-between gap-3 rounded-xl border-[1.25px] border-dashed px-4 py-3 transition',
              dragging ? 'border-zinc-900 bg-zinc-50' : 'border-zinc-300 bg-zinc-50/50',
            )}
          >
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-700">
                <i className="fa-solid fa-file-excel text-[13px]" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-zinc-800">{selectedFile.name}</p>
                <p className="mt-0.5 text-[11px] text-zinc-500">
                  {formatPackageSize(selectedFile.size)} · 仅更新表格字段信息
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => picker.current?.click()}
                className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-40"
              >
                重新选择文件
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={resetPreview}
                className="rounded-lg px-2 py-1.5 text-[11px] text-zinc-400 hover:text-zinc-700 disabled:opacity-40"
              >
                清空
              </button>
            </div>
          </div>
        )}

        <p className="rounded-xl bg-zinc-50 px-3.5 py-2.5 text-[11px] leading-relaxed text-zinc-500">
          规则：按 <strong className="font-medium text-zinc-700">Skill 名称</strong> 去重，绝不删除目录中已有 Skill。首次出现为新增草稿；同名只更新有差异的字段，空白单元格保留原值。Skill 文件包请在单个 Skill 中维护。
        </p>

        {error && (
          <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
            {error}
          </p>
        )}

        {(progress || previewRows.length > 0) && (
          <p role="status" className="text-xs text-zinc-600">
            {progress || (
              <>
                共 <strong>{previewRows.length}</strong> 行：新增 <strong>{createCount}</strong>、更新{' '}
                <strong>{updateCount}</strong>、无变化 <strong>{unchangedCount}</strong>
                {invalidCount > 0 ? <>、无法导入 <strong className="text-rose-600">{invalidCount}</strong></> : null}
                {savedCount > 0 ? <> · 已保存 <strong className="text-emerald-700">{savedCount}</strong> 行</> : null}
              </>
            )}
          </p>
        )}

        {previewRows.length > 0 && (
          <div className="max-h-96 overflow-auto rounded-xl border border-zinc-200/80">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-zinc-50 text-[11px] text-zinc-500">
                <tr>
                  <th className="p-2.5 font-medium">行号</th>
                  <th className="p-2.5 font-medium">Skill 名称</th>
                  <th className="p-2.5 font-medium">版本号</th>
                  <th className="p-2.5 font-medium">处理结果</th>
                  <th className="p-2.5 font-medium">变更字段或原因</th>
                </tr>
              </thead>
              <tbody>
                {previewRows.map(({ row, plan }) => {
                  const result = results[row.row];
                  const oldVersion = plan.existing?.version?.trim() || '1.0.0';
                  const nextVersion = plan.skill?.version?.trim() || row.cells.版本号?.trim() || '1.0.0';
                  return (
                    <tr key={row.row} className="border-t border-zinc-100 align-top">
                      <td className="p-2.5 tabular-nums text-zinc-400">{row.row}</td>
                      <td className="p-2.5 font-medium text-zinc-800">{row.name || '（未填）'}</td>
                      <td className="p-2.5 whitespace-nowrap tabular-nums text-zinc-600">
                        {plan.existing && plan.versionChanged ? (
                          <span className="font-medium text-sky-700">
                            {oldVersion} → {nextVersion}
                          </span>
                        ) : (
                          nextVersion
                        )}
                      </td>
                      <td className="p-2.5 whitespace-nowrap">
                        {result ? (
                          <span className={cn(
                            'inline-flex rounded-md px-1.5 py-0.5 text-[11px] font-medium',
                            result.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700',
                          )}>
                            {result.label}
                          </span>
                        ) : (
                          <span className={cn('inline-flex rounded-md px-1.5 py-0.5 text-[11px] font-medium', actionBadgeClass[plan.action])}>
                            {actionLabel[plan.action]}
                          </span>
                        )}
                      </td>
                      <td className="p-2.5 text-zinc-600">
                        {plan.action === 'update' && plan.skill && plan.existing ? (
                          <FieldChanges
                            before={skillSheetMetadata(plan.existing)}
                            after={skillSheetMetadata(plan.skill)}
                            fields={plan.changes}
                          />
                        ) : (
                          plan.error || plan.changes.join('、') || (plan.action === 'create' ? '新建草稿' : '—')
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </CenterModal>
  </>;
}

function FieldChanges({ before, after, fields }: {
  before: Record<string, string>;
  after: Record<string, string>;
  fields: string[];
}) {
  return (
    <details>
      <summary className="cursor-pointer">{fields.join('、')}</summary>
      <dl className="mt-2 space-y-1">
        {fields.map(field => (
          <div key={field}>
            <dt className="font-medium text-zinc-700">{field}</dt>
            <dd className="whitespace-pre-wrap break-words text-zinc-500">
              {before[field] || '（空）'} → {after[field] || '（空）'}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
