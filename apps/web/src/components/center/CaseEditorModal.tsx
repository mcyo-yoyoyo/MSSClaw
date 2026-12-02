/**
 * [INPUT]: 门户案例、原件预览、材料标签提炼和审批。
 * [OUTPUT]: 提供 CaseEditorModal 编辑运营内容或提报 Agent 案例。
 * [POS]: Agent Hub 提报从上传原件提炼标签。审批通过后展示案例。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useEffect, useRef, useState } from 'react';
import { CenterModal } from '@/components/center/CenterShell';
import {
  FormField,
  FormInput,
  FormSelect,
  FormTextarea,
  ModalActions,
} from '@/components/center/CenterFormFields';
import { OwnershipFormFields } from '@/components/center/OrgAssetFilters';
import { CaseDocumentPreview } from '@/components/content/CaseDocumentPreview';
import {
  PORTAL_CONTENT_TYPE_LABELS,
  PORTAL_OPS_TYPE_OPTIONS,
  type PortalContentItem,
} from '@/domain/prototype/portalContent';
import type { AssetVisibility, DeptId, RegionId } from '@/domain/orgTaxonomy';
import { captureWorkspaceUploadContext } from '@/api/blobApi';
import { tagAgentMaterial } from '@/domain/agentMaterialTags';
import { getCurrentUserId, getCurrentUserName } from '@/domain/currentUser';
import {
  CASE_LAYOUT_PREVIEW_ACCEPT,
  CASE_PREVIEW_ACCEPT,
  CASE_PREVIEW_BLOB_MAX_MB,
  CASE_PREVIEW_MAX_MB,
  formatFileSize,
  needsLayoutPreviewCompanion,
  previewKindIcon,
  previewKindLabel,
  readCaseLayoutPreviewFile,
  readCasePreviewFile,
  resolveOnlinePreviewFile,
} from '@/domain/casePreview';
import {
  inferBusinessScenarioFromTags,
  listVisibleBusinessScenarioCategories,
  scenarioTagsForBusiness,
  type BusinessScenarioId,
} from '@/domain/businessScenarios';
import { featuredScenarioMountHint } from '@/domain/scenarioPackOps';
import { usePortalContentStore } from '@/stores/portalContentStore';
import { useAssetApprovalStore } from '@/stores/assetApprovalStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { cn } from '@/lib/utils';

type EditorTarget = string | 'new' | null;

function emptyItem(): PortalContentItem {
  const today = new Date().toISOString().slice(0, 10);
  const name = getCurrentUserName() || 'MSS';
  return {
    id: '',
    type: 'case',
    title: '',
    desc: '',
    icon: 'fa-lightbulb',
    ownerDeptIds: [],
    ownerRegionId: null,
    publisher: name,
    publisherUserId: getCurrentUserId() || undefined,
    visibility: 'public',
    publishedAt: today,
    scenarioTags: [],
    published: true,
    painPoint: '',
    impactMetric: '',
    steps: [],
    isGold: false,
    packageVersion: '1.0.0',
    previewFile: null,
    layoutPreviewFile: null,
    homepageUrl: '',
  };
}

function normalizeForm(item: PortalContentItem): PortalContentItem {
  const type =
    item.type === 'insight' || item.type === 'playbook' ? 'news' : item.type;
  return {
    ...emptyItem(),
    ...item,
    type,
    ownerDeptIds: Array.isArray(item.ownerDeptIds) ? item.ownerDeptIds : [],
    scenarioTags: Array.isArray(item.scenarioTags) ? item.scenarioTags : [],
    steps: Array.isArray(item.steps) ? item.steps : [],
    previewFile: item.previewFile ?? null,
    layoutPreviewFile: item.layoutPreviewFile ?? null,
    homepageUrl: item.homepageUrl ?? '',
  };
}

function hasAdvancedFields(item: PortalContentItem): boolean {
  return Boolean(
    item.painPoint ||
      item.impactMetric ||
      (item.steps && item.steps.length > 0) ||
      item.primarySkillId ||
      item.skillId ||
      item.agentId ||
      item.toolId ||
      item.kbDocId ||
      item.isGold ||
      (item.type !== 'case' && item.type !== 'insight' && item.type !== 'playbook'),
  );
}

interface CaseEditorModalProps {
  target: EditorTarget;
  onClose: () => void;
  onSaved?: (item: PortalContentItem) => void;
  defaultType?: PortalContentItem['type'];
  defaultScenarioTags?: string[];
  /** 业务提报默认选中的业务场景篮子 */
  defaultBusinessId?: BusinessScenarioId;
  /** 运营直接保存，业务提报保存草稿后进入审批。 */
  variant?: 'ops' | 'submit';
  /** Agent Hub 提报案例时可关联的可见 Agent；关联后审批通过即展示在对应详情页 */
  agentOptions?: Array<{ id: string; name: string }>;
}

export function CaseEditorModal({
  target,
  onClose,
  onSaved,
  defaultType = 'case',
  defaultScenarioTags,
  defaultBusinessId,
  variant = 'ops',
  agentOptions = [],
}: CaseEditorModalProps) {
  const items = usePortalContentStore((s) => s.items);
  const upsertItem = usePortalContentStore((s) => s.upsertItem);
  const showToast = usePortalContentStore((s) => s.showToast);
  const [form, setForm] = useState<PortalContentItem>(emptyItem());
  const [businessId, setBusinessId] = useState<BusinessScenarioId>('S1');
  const [uploading, setUploading] = useState(false);
  const uploadGeneration = useRef(0);
  const originalContext = useRef<(() => boolean) | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const isSubmit = variant === 'submit';

  useEffect(() => {
    originalContext.current = null;
    setUploading(false);
    return () => { uploadGeneration.current += 1; };
  }, [target]);

  useEffect(() => {
    if (!target) return;
    if (target === 'new') {
      const t =
        defaultType === 'insight' || defaultType === 'playbook' ? 'news' : defaultType;
      const biz =
        defaultBusinessId ??
        inferBusinessScenarioFromTags(defaultScenarioTags) ??
        'S1';
      const tags =
        defaultScenarioTags?.length
          ? [...defaultScenarioTags]
          : scenarioTagsForBusiness(biz);
      setForm({
        ...emptyItem(),
        type: isSubmit ? 'case' : t,
        scenarioTags: tags,
        published: isSubmit ? false : true,
        visibility: isSubmit ? 'org' : 'public',
      });
      setBusinessId(biz);
      setAdvancedOpen(false);
      return;
    }
    const existing = items.find((i) => i.id === target);
    const normalized = existing ? normalizeForm(existing) : emptyItem();
    setForm(normalized);
    setBusinessId(inferBusinessScenarioFromTags(normalized.scenarioTags) ?? 'S1');
    setAdvancedOpen(!isSubmit && hasAdvancedFields(normalized));
  }, [target, items, defaultType, defaultScenarioTags, defaultBusinessId, isSubmit]);

  if (!target) return null;

  const isNew = target === 'new';

  const applyBusiness = (biz: BusinessScenarioId) => {
    setBusinessId(biz);
    setForm((prev) => ({
      ...prev,
      scenarioTags: scenarioTagsForBusiness(biz),
    }));
  };

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    const generation = ++uploadGeneration.current;
    setUploading(true);
    try {
      const allowBlobQuota = useWorkspaceStore.getState().apiConnected;
      const isSameWorkspace = captureWorkspaceUploadContext();
      const previewFile = await readCasePreviewFile(file, { allowBlobQuota });
      if (generation !== uploadGeneration.current) return;
      if (!isSameWorkspace()) throw new Error('工作区或登录状态已变更，请重新上传材料');
      const result = isSubmit || form.agentId ? await tagAgentMaterial(file) : {};
      if (!isSameWorkspace()) throw new Error('工作区或登录状态已变更，请重新上传材料');
      if (generation !== uploadGeneration.current) return;
      originalContext.current = isSameWorkspace;
      setForm((prev) => ({
        ...prev,
        title: isSubmit && !prev.title.trim() ? file.name.replace(/\.[^./]+$/, '') : prev.title,
        previewFile: { ...previewFile, ...result },
        // 主附件换成原生视觉格式时，清空多余视觉预览件
        layoutPreviewFile: needsLayoutPreviewCompanion(previewFile.kind)
          ? prev.layoutPreviewFile
          : null,
        icon:
          prev.icon === 'fa-lightbulb' || !prev.icon
            ? previewKindIcon(previewFile.kind)
            : prev.icon,
      }));
      showToast(
        needsLayoutPreviewCompanion(previewFile.kind)
          ? `已上传原件：${previewFile.name}（建议另传 PDF/图片作视觉预览）`
          : `已上传预览文件：${previewFile.name}`,
      );
    } catch (err) {
      if (generation === uploadGeneration.current) showToast(err instanceof Error ? err.message : '上传失败');
    } finally {
      if (generation === uploadGeneration.current) setUploading(false);
    }
  };

  const handleLayoutUpload = async (file: File | undefined) => {
    if (!file) return;
    const generation = ++uploadGeneration.current;
    setUploading(true);
    try {
      const allowBlobQuota = useWorkspaceStore.getState().apiConnected;
      const layoutPreviewFile = await readCaseLayoutPreviewFile(file, { allowBlobQuota });
      if (generation !== uploadGeneration.current) return;
      setForm((prev) => ({ ...prev, layoutPreviewFile }));
      showToast(`已上传视觉预览：${layoutPreviewFile.name}`);
    } catch (err) {
      if (generation === uploadGeneration.current) showToast(err instanceof Error ? err.message : '上传失败');
    } finally {
      if (generation === uploadGeneration.current) setUploading(false);
    }
  };

  const handleSave = () => {
    if (uploading) {
      showToast('材料正在处理中，请稍候');
      return;
    }
    if (form.previewFile && originalContext.current && !originalContext.current()) {
      setForm((prev) => ({ ...prev, previewFile: null, layoutPreviewFile: null }));
      showToast('工作区或登录状态已变更，请重新上传材料');
      return;
    }
    const title = form.title.trim();
    if (!title) {
      showToast('请填写标题');
      return;
    }
    const link = (form.homepageUrl ?? '').trim();
    const hasMaterial =
      Boolean(form.previewFile?.dataUrl || form.previewFile?.url) ||
      (!isSubmit && Boolean(link && link !== '#'));
    if (!hasMaterial) {
      showToast(isSubmit ? '请上传案例原件' : '请上传预览附件，或填写文档/演示链接');
      return;
    }
    const tags =
      form.scenarioTags?.length
        ? form.scenarioTags
        : scenarioTagsForBusiness(businessId);
    if (!tags.length) {
      showToast('请选择业务场景');
      return;
    }
    if (isSubmit && !agentOptions.some((agent) => agent.id === form.agentId)) {
      showToast(agentOptions.length ? '请选择案例关联的 Agent' : '暂无可关联的 Agent');
      return;
    }
    const mount = featuredScenarioMountHint(tags);
    if (!mount.ok) {
      showToast(mount.hint);
      return;
    }

    const type =
      form.type === 'insight' || form.type === 'playbook' ? 'news' : form.type;
    const id = isNew
      ? isSubmit
        ? `portal-submit-${Date.now()}`
        : `portal-ops-${Date.now()}`
      : (target as string);
    const saved: PortalContentItem = {
      ...form,
      id,
      type: isSubmit ? 'case' : type,
      title,
      desc: form.desc.trim(),
      homepageUrl: link || undefined,
      scenarioTags: tags,
      painPoint: form.painPoint?.trim() || undefined,
      impactMetric: form.impactMetric?.trim() || undefined,
      steps: (form.steps ?? []).map((s) => s.trim()).filter(Boolean),
      publishedAt: form.publishedAt || new Date().toISOString().slice(0, 10),
      ownerDeptIds: (form.ownerDeptIds ?? []) as DeptId[],
      ownerRegionId: (form.ownerRegionId ?? null) as RegionId | null,
      visibility: (form.visibility ?? (isSubmit ? 'org' : 'public')) as AssetVisibility,
      published: isSubmit ? false : form.published !== false,
      skillId: form.skillId || form.primarySkillId,
      primarySkillId: form.primarySkillId || form.skillId,
      agentId: form.agentId?.trim() || undefined,
      previewFile: form.previewFile ?? null,
      layoutPreviewFile: needsLayoutPreviewCompanion(form.previewFile?.kind)
        ? form.layoutPreviewFile ?? null
        : null,
    };
    upsertItem(saved, isNew);
    onSaved?.(saved);
    onClose();

    if (isSubmit) {
      useAssetApprovalStore.getState().openApproval({
        kind: 'portal',
        assetId: id,
        assetName: title,
        reasons: ['publish_executable'],
      });
      showToast('案例已提报，进入上架审批');
      return;
    }
    showToast(saved.published !== false ? '已保存并上架到场景案例' : '已保存为草稿');
  };

  return (
    <CenterModal
      open={!!target}
      title={
        isSubmit ? '提报场景案例' : isNew ? '配置场景案例材料' : '编辑场景案例材料'
      }
      onClose={onClose}
      size="lg"
      elevate
      actions={
        <ModalActions
          onCancel={onClose}
          onSave={handleSave}
          saveLabel={isSubmit ? '提交审批' : undefined}
        />
      }
    >
      <div className="space-y-4 text-left">
        <p className="rounded-lg bg-zinc-50 px-3 py-2 text-[11px] leading-relaxed text-zinc-500">
          {isSubmit
            ? '上传案例原件并选择业务场景、关联 Agent。系统从原件提炼标签。审批通过后，案例会展示在场景案例画廊和关联 Agent 的「案例与方案包」。'
            : '主区对齐业务侧「场景卡 → 文档画廊」：标题、业务场景、预览附件/链接与组织可见性。打样挂载与成效补充在进阶区按需填写。'}
        </p>

        <section className="space-y-3 rounded-xl border border-zinc-100 p-3">
          <h4 className="text-[11px] font-semibold tracking-wide text-zinc-800">场景案例材料</h4>
          <FormField label="标题">
            <FormInput
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder={isSubmit ? '上传后默认使用文件名，可修改' : '画廊幻灯与 How to 条目标题'}
            />
          </FormField>
          {!isSubmit && (
            <FormField label="描述">
              <FormTextarea
                rows={2}
                value={form.desc}
                onChange={(e) => setForm({ ...form, desc: e.target.value })}
                placeholder="一句话说明材料用途"
              />
            </FormField>
          )}
          <FormField
            label="业务场景"
            hint={
              featuredScenarioMountHint(
                form.scenarioTags?.length
                  ? form.scenarioTags
                  : scenarioTagsForBusiness(businessId),
              ).hint
            }
          >
            <FormSelect
              value={businessId}
              onChange={(e) => applyBusiness(e.target.value as BusinessScenarioId)}
            >
              {listVisibleBusinessScenarioCategories().map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </FormSelect>
          </FormField>

          {isSubmit ? (
            <FormField
              label="关联 Agent"
              hint="审批通过后，案例及上传文件会展示在该 Agent 的「案例与方案包」中"
            >
              <FormSelect
                value={form.agentId ?? ''}
                onChange={(e) =>
                  setForm({ ...form, agentId: e.target.value || undefined })
                }
                disabled={!agentOptions.length}
              >
                <option value="">
                  {agentOptions.length ? '—请选择 Agent—' : '暂无可关联的 Agent'}
                </option>
                {agentOptions.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                  </option>
                ))}
              </FormSelect>
            </FormField>
          ) : null}

          <h5 className="pt-1 text-[10px] font-semibold tracking-wide text-zinc-400">
            案例文件（PDF / PPT / Word / Excel / 图片 / 视频）
          </h5>
          <p className="text-[10px] leading-snug text-zinc-500">
            PPT/Word 作原件时可另传 PDF 或图片作为视觉预览；业务侧将优先展示视觉预览件。
          </p>
          {form.previewFile ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50/80 px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white">
                    <i
                      className={cn(
                        'fa-solid text-[12px]',
                        previewKindIcon(form.previewFile.kind),
                      )}
                    />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[12px] font-medium text-zinc-800">
                      {form.previewFile.name}
                    </p>
                    <p className="text-[10px] text-zinc-400">
                      原件 · {previewKindLabel(form.previewFile.kind)} ·{' '}
                      {formatFileSize(form.previewFile.size)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() =>
                    setForm({ ...form, previewFile: null, layoutPreviewFile: null })
                  }
                  className="shrink-0 rounded-lg border border-red-200 px-2.5 py-1 text-[10px] font-medium text-red-600 hover:bg-red-50"
                >
                  移除
                </button>
              </div>

              {needsLayoutPreviewCompanion(form.previewFile.kind) ? (
                <div className="space-y-2 rounded-xl border border-dashed border-zinc-300 bg-white px-3 py-3">
                  <p className="text-[11px] font-semibold text-zinc-800">
                    视觉预览件（推荐）
                  </p>
                  <p className="text-[10px] leading-snug text-zinc-500">
                    上传 PDF 或图片后，业务用户将看到版式预览；未上传则仅显示文本大纲。
                  </p>
                  {form.layoutPreviewFile ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-zinc-50/80 px-2.5 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-[12px] font-medium text-zinc-800">
                          {form.layoutPreviewFile.name}
                        </p>
                        <p className="text-[10px] text-zinc-400">
                          {previewKindLabel(form.layoutPreviewFile.kind)} ·{' '}
                          {formatFileSize(form.layoutPreviewFile.size)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setForm({ ...form, layoutPreviewFile: null })}
                        className="shrink-0 rounded-lg border border-red-200 px-2 py-1 text-[10px] font-medium text-red-600 hover:bg-red-50"
                      >
                        移除
                      </button>
                    </div>
                  ) : (
                    <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-zinc-300 bg-zinc-50/50 px-3 py-4 text-center transition hover:border-zinc-400">
                      <span className="text-[12px] font-medium text-zinc-700">
                        {uploading ? '上传中…' : '上传 PDF / 图片作视觉预览'}
                      </span>
                      <input
                        type="file"
                        accept={CASE_LAYOUT_PREVIEW_ACCEPT}
                        className="hidden"
                        disabled={uploading}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          void handleLayoutUpload(f);
                        }}
                      />
                    </label>
                  )}
                </div>
              ) : null}

              {(() => {
                const online = resolveOnlinePreviewFile(form);
                if (!online) return null;
                const hasLayout =
                  Boolean(
                    form.layoutPreviewFile?.dataUrl || form.layoutPreviewFile?.url,
                  ) && needsLayoutPreviewCompanion(form.previewFile?.kind);
                return (
                  <>
                    <p className="text-[10px] leading-snug text-zinc-500">
                      {hasLayout
                        ? '以下为业务用户所见：视觉预览（PDF/图片）；下载仍指向原件。'
                        : needsLayoutPreviewCompanion(form.previewFile.kind)
                          ? form.previewFile.kind === 'pptx'
                            ? '以下预览与业务用户前端一致：按幻灯片页面展示；动画与少数特殊对象会静态或简化。'
                            : '以下预览与业务用户前端一致（文本大纲，非版式效果）。建议上传视觉预览件。'
                          : '以下预览与业务用户前端一致。'}
                    </p>
                    <CaseDocumentPreview
                      file={online}
                      downloadFile={form.previewFile}
                    />
                  </>
                );
              })()}
            </div>
          ) : (
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-zinc-300 bg-zinc-50/50 px-4 py-6 text-center transition hover:border-zinc-400 hover:bg-zinc-50">
              <i className="fa-solid fa-cloud-arrow-up mb-2 text-lg text-zinc-400" />
              <span className="text-[12px] font-medium text-zinc-700">
                {uploading ? '正在读取材料…' : '点击上传案例原件'}
              </span>
              <span className="mt-1 max-w-sm text-[10px] leading-snug text-zinc-400">
                支持 PDF / PPT / Word / Excel / 图片 / 视频。离线缓存 ≤{' '}
                {CASE_PREVIEW_MAX_MB}MB；连接共享 API 后可至 {CASE_PREVIEW_BLOB_MAX_MB}
                MB（自动外提）。PPT/Word 上传后可再挂 PDF/图片作视觉预览。
              </span>
              <input
                type="file"
                accept={CASE_PREVIEW_ACCEPT}
                className="hidden"
                disabled={uploading}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  void handleUpload(f);
                }}
              />
            </label>
          )}

          {!isSubmit && (
            <FormField
              label="文档 / 演示链接"
              hint="无附件时可填外链；画廊将作为链接幻灯展示。"
            >
              <FormInput
                value={form.homepageUrl ?? ''}
                onChange={(e) => setForm({ ...form, homepageUrl: e.target.value })}
                placeholder="https://"
              />
            </FormField>
          )}
        </section>

        <section className="space-y-3 rounded-xl border border-zinc-100 p-3">
          <h4 className="text-[11px] font-semibold tracking-wide text-zinc-800">
            组织可见性
          </h4>
          <OwnershipFormFields
            ownerDeptIds={form.ownerDeptIds ?? []}
            ownerRegionId={form.ownerRegionId ?? null}
            sourceType="internal"
            lockSource={isSubmit}
            visibility={(form.visibility ?? (isSubmit ? 'org' : 'public')) as AssetVisibility}
            homepageUrl={form.homepageUrl}
            onChange={(patch) => {
              const { sourceType: _src, homepageUrl: _url, ...rest } = patch;
              void _src;
              void _url;
              setForm({
                ...form,
                ...rest,
                ownerDeptIds:
                  (patch.ownerDeptIds as DeptId[] | undefined) ?? form.ownerDeptIds,
                ownerRegionId:
                  patch.ownerRegionId !== undefined
                    ? (patch.ownerRegionId as RegionId | null)
                    : form.ownerRegionId,
                homepageUrl: form.homepageUrl,
              });
            }}
          />
        </section>

        {!isSubmit ? (
          <section className="rounded-xl border border-zinc-100">
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-2.5 text-left"
            >
              <span className="text-[11px] font-semibold tracking-wide text-zinc-800">
                进阶
                <span className="ml-2 font-normal text-zinc-400">
                  类型 / 成效补充 / 打样挂载 / 上架
                </span>
              </span>
              <i
                className={cn(
                  'fa-solid fa-chevron-down text-[10px] text-zinc-400 transition',
                  advancedOpen && 'rotate-180',
                )}
              />
            </button>
            {advancedOpen ? (
              <div className="space-y-3 border-t border-zinc-100 p-3">
                <div className="grid grid-cols-2 gap-2">
                  <FormField label="类型">
                    <FormSelect
                      value={
                        form.type === 'insight' || form.type === 'playbook'
                          ? 'news'
                          : form.type
                      }
                      onChange={(e) => {
                        const next = e.target.value as PortalContentItem['type'];
                        setForm({
                          ...form,
                          type: next,
                          icon:
                            next === 'training'
                              ? 'fa-graduation-cap'
                              : next === 'news'
                                ? 'fa-newspaper'
                                : form.icon || 'fa-lightbulb',
                        });
                      }}
                    >
                      {PORTAL_OPS_TYPE_OPTIONS.map((t) => (
                        <option key={t} value={t}>
                          {PORTAL_CONTENT_TYPE_LABELS[t]}
                        </option>
                      ))}
                    </FormSelect>
                  </FormField>
                  <FormField label="发布日期">
                    <FormInput
                      type="date"
                      value={form.publishedAt}
                      onChange={(e) =>
                        setForm({ ...form, publishedAt: e.target.value })
                      }
                    />
                  </FormField>
                </div>
                <FormField label="发布人">
                  <FormInput
                    value={form.publisher ?? ''}
                    onChange={(e) => setForm({ ...form, publisher: e.target.value })}
                  />
                </FormField>
                <FormField label="业务痛点（可选）">
                  <FormTextarea
                    rows={2}
                    value={form.painPoint ?? ''}
                    onChange={(e) => setForm({ ...form, painPoint: e.target.value })}
                    placeholder="补充说明，写入 How to / 导出包"
                  />
                </FormField>
                <FormField label="成效指标（可选）">
                  <FormInput
                    value={form.impactMetric ?? ''}
                    onChange={(e) =>
                      setForm({ ...form, impactMetric: e.target.value })
                    }
                    placeholder="如：闭环 2 天 → 4 小时"
                  />
                </FormField>
                <FormField label="步骤（每行一步，可选）">
                  <FormTextarea
                    rows={3}
                    value={(form.steps ?? []).join('\n')}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        steps: e.target.value
                          .split('\n')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </FormField>
                <FormField
                  label="场景标签（高级补标签）"
                  hint="默认由业务场景写入；可追加自定义标签。"
                >
                  <FormInput
                    value={(form.scenarioTags ?? []).join(', ')}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        scenarioTags: e.target.value
                          .split(',')
                          .map((t) => t.trim())
                          .filter(Boolean),
                      })
                    }
                    placeholder="价格监测, offer"
                  />
                </FormField>
                <div className="grid grid-cols-2 gap-2">
                  <FormField label="金牌 Skill ID">
                    <FormInput
                      value={form.primarySkillId ?? form.skillId ?? ''}
                      onChange={(e) => {
                        const v = e.target.value || undefined;
                        setForm({ ...form, primarySkillId: v, skillId: v });
                      }}
                      placeholder="skill-price-monitor"
                    />
                  </FormField>
                  <FormField label="专家 Agent ID">
                    <FormInput
                      value={form.agentId ?? ''}
                      onChange={(e) =>
                        setForm({ ...form, agentId: e.target.value || undefined })
                      }
                      placeholder="agent-price-monitor"
                    />
                  </FormField>
                  <FormField label="Tool ID">
                    <FormInput
                      value={form.toolId ?? ''}
                      onChange={(e) =>
                        setForm({ ...form, toolId: e.target.value || undefined })
                      }
                      placeholder="tool-hw-assistant"
                    />
                  </FormField>
                  <FormField label="知识库文档 ID">
                    <FormInput
                      value={form.kbDocId ?? ''}
                      onChange={(e) =>
                        setForm({ ...form, kbDocId: e.target.value || undefined })
                      }
                      placeholder="kb-offer-monitor"
                    />
                  </FormField>
                </div>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    className="accent-claw-600"
                    checked={Boolean(form.isGold)}
                    onChange={(e) => setForm({ ...form, isGold: e.target.checked })}
                  />
                  <span className="text-[13px]">标记为金案例（排序优先）</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    className="accent-claw-600"
                    checked={form.published !== false}
                    onChange={(e) =>
                      setForm({ ...form, published: e.target.checked })
                    }
                  />
                  <span className="text-[13px]">上架到 MSS 场景案例货架</span>
                </label>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </CenterModal>
  );
}

export type { EditorTarget as CaseEditorTarget };
