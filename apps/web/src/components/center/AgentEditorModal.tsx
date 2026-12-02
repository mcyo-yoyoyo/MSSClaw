/**
 * [INPUT]: Agent 目录、材料标签提炼、工作区文件上传与审批。
 * [OUTPUT]: 提供 AgentEditorModal 用于创建和编辑 Agent。
 * [POS]: 保存版本、运行配置、原包和带标签的案例附件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { AssetApprovalReason } from '@/domain/assetApproval';
import { useEffect, useMemo, useState } from 'react';
import { storeImageDataUrl } from '@/api/blobApi';
import { useAgentEditorMaterials } from './useAgentEditorMaterials';
import { AgentRuntimeFields } from './AgentRuntimeFields';
import { CenterModal } from '@/components/center/CenterShell';
import {
  FormField,
  FormInput,
  FormSelect,
  FormTextarea,
  ModalActions,
} from '@/components/center/CenterFormFields';
import {
  getBusinessScenarioMeta,
  type BusinessScenarioId,
} from '@/domain/businessScenarios';
import {
  AGENT_CAPABILITY_TYPES,
  type AgentCapabilityTypeId,
} from '@/domain/agentHubFilters';
import type { PrototypeAgentSeed } from '@/domain/prototype/types';
import {
  HQ_DEPTS,
  REGIONS,
  type AssetVisibility,
  type DeptId,
  type RegionId,
} from '@/domain/orgTaxonomy';
import {
  chatIdForBusinessScenario,
  resolveAgentBusinessScenario,
  resolveAgentFeaturedInDoTask,
} from '@/domain/agentBusinessScenarios';
import { DO_TASK_FEATURED_HINT } from '@/domain/capabilityShelf';
import { useMarketplaceStore } from '@/stores/marketplaceStore';
import { useAssetApprovalStore } from '@/stores/assetApprovalStore';
import { useBusinessScenarioCatalogStore } from '@/stores/businessScenarioCatalogStore';
import {
  formatPackageSize,
  PACKAGE_UPLOAD_MAX_LABEL,
} from '@/domain/packageUpload';
import { assetCreatorName } from '@/domain/assetCreator';
import { getCurrentUserId, getCurrentUserName } from '@/domain/currentUser';
import { shareSyncSaveHint } from '@/domain/shareSync';
import {
  AGENT_AVATAR_PRESETS,
  DEFAULT_AGENT_AVATAR_PRESET_ID,
} from '@/domain/agentAvatars';
import { AgentPortrait } from '@/components/brand/AgentPortrait';
import { cn } from '@/lib/utils';
import { useSessionStore } from '@/stores/sessionStore';
import { requireLogin } from '@/stores/authGateStore';

export type AgentEditorTarget = string | 'new' | null;

const AVATAR_MAX_BYTES = 512 * 1024;
function readAvatarFile(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (file.size > AVATAR_MAX_BYTES) {
      reject(new Error('头像请小于 512KB'));
      return;
    }
    if (!file.type.startsWith('image/')) {
      reject(new Error('请选择图片文件'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取失败'));
    reader.readAsDataURL(file);
  }).then((dataUrl) => storeImageDataUrl(file, dataUrl));
}

function emptyAgent(): PrototypeAgentSeed {
  const name = getCurrentUserName() || 'Mcyo';
  return {
    id: '',
    name: '',
    desc: '',
    category: 'office',
    bizLine: 'MSS 全员',
    homeTag: 'mkt',
    author: name,
    publisher: name,
    publisherUserId: getCurrentUserId() || undefined,
    published: false,
    invokes: 0,
    skillIds: [],
    primarySkillId: undefined,
    demoPrompt: '',
    planSteps: [],
    chatId: 'marketing',
    icon: 'fa-robot',
    color: 'from-[#18181b] to-[#18181b]',
    avatarPresetId: DEFAULT_AGENT_AVATAR_PRESET_ID,
    avatarUrl: undefined,
    systemPrompt: '',
    caseAttachments: [],
    visibility: 'org',
    businessScenarioId: undefined,
  };
}

function normalizeAgent(agent: PrototypeAgentSeed): PrototypeAgentSeed {
  return {
    ...emptyAgent(),
    ...agent,
    skillIds: Array.isArray(agent.skillIds) ? agent.skillIds : [],
    planSteps: Array.isArray(agent.planSteps) ? agent.planSteps : [],
    author: assetCreatorName(agent) || agent.author || '',
    systemPrompt: agent.systemPrompt ?? '',
    demoPrompt: agent.demoPrompt ?? '',
    caseAttachments: Array.isArray(agent.caseAttachments) ? agent.caseAttachments : [],
    avatarPresetId: agent.avatarUrl
      ? undefined
      : agent.avatarPresetId || DEFAULT_AGENT_AVATAR_PRESET_ID,
    avatarUrl: agent.avatarUrl,
    featuredInDoTask: resolveAgentFeaturedInDoTask(agent),
    visibility:
      agent.visibility === 'public' ? 'public' : 'org',
    businessScenarioId: resolveAgentBusinessScenario(agent) ?? undefined,
  };
}

interface AgentEditorModalProps {
  target: AgentEditorTarget;
  onClose: () => void;
  onLoginReplay?: (target: Exclude<AgentEditorTarget, null>) => void;
}

/** 空字符串和空数组清理后，仅在至少有一个有效字段时保留嵌套对象。 */
function compactObject<T extends object>(value: T): T | undefined {
  return Object.values(value).some((item) => item !== undefined) ? value : undefined;
}

export function AgentEditorModal(props: AgentEditorModalProps) {
  const existing = useMarketplaceStore((state) => state.agents.find((agent) => agent.id === props.target));
  if (!props.target || (props.target !== 'new' && !existing)) return null;
  return <AgentEditorSession key={props.target} {...props} target={props.target} existing={existing} />;
}

function AgentEditorSession({ target, onClose, onLoginReplay, existing }: AgentEditorModalProps & {
  target: string;
  existing?: PrototypeAgentSeed;
}) {
  const isAuthenticated = useSessionStore((s) => s.isAuthenticated);
  const upsertAgent = useMarketplaceStore((s) => s.upsertAgent);
  const showToast = useMarketplaceStore((s) => s.showToast);
  const hydrateBusinessCatalog = useBusinessScenarioCatalogStore((s) => s.hydrate);
  const [form, setForm] = useState<PrototypeAgentSeed>(() => existing ? normalizeAgent(existing) : emptyAgent());
  const materials = useAgentEditorMaterials(target, form, setForm, showToast);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const categories = useBusinessScenarioCatalogStore((s) => s.categories);
  const businessOptions = useMemo(() => categories.filter((item) => item.tabVisible), [categories]);

  useEffect(() => {
    hydrateBusinessCatalog();
  }, [hydrateBusinessCatalog]);

  useEffect(() => {
    if (isAuthenticated) return;
    const replayTarget = target;
    onClose();
    requireLogin('submit-agent', () => onLoginReplay?.(replayTarget));
  }, [isAuthenticated, onClose, onLoginReplay, target]);

  if (!isAuthenticated) return null;

  const isNew = target === 'new';
  const title = isNew
    ? '创建 Agent'
    : existing?.name.trim() || 'Agent';

  const handleClose = () => {
    materials.cancel();
    onClose();
  };

  const toggleCapabilityType = (capabilityTypeId: AgentCapabilityTypeId) => {
    setForm((current) => {
      const selected = current.capabilityTypeIds ?? [];
      return {
        ...current,
        capabilityTypeIds: selected.includes(capabilityTypeId)
          ? selected.filter((id) => id !== capabilityTypeId)
          : [...selected, capabilityTypeId],
      };
    });
  };

  const toggleOwnerDept = (deptId: DeptId) => {
    setForm((current) => {
      const selected = current.ownerDeptIds ?? [];
      return {
        ...current,
        ownerDeptIds: selected.includes(deptId)
          ? selected.filter((id) => id !== deptId)
          : [...selected, deptId],
      };
    });
  };

  const toggleOwnerRegion = (regionId: RegionId) => {
    setForm((current) => {
      const selected = current.ownerRegionIds ?? [];
      return {
        ...current,
        ownerRegionIds: selected.includes(regionId)
          ? selected.filter((id) => id !== regionId)
          : [...selected, regionId],
      };
    });
  };

  const handleSave = () => {
    if (!materials.canSave()) return;
    const name = form.name.trim();
    if (!name) {
      showToast('请填写 Agent 名称');
      return;
    }
    if (!form.systemPrompt?.trim()) {
      showToast('请填写 Persona（人设）');
      return;
    }
    if (!form.businessScenarioId) {
      showToast('请选择业务场景分类');
      return;
    }
    const prev = existing;
    const creator = form.author?.trim() || getCurrentUserName() || 'Mcyo';
    const previousCreator = prev ? assetCreatorName(prev) : '';
    const creatorEdited = !prev || creator !== previousCreator;
    const id = isNew ? `agent-${Date.now()}` : target;
    const reasons: AssetApprovalReason[] = [];
    if (isNew || (form.published && !prev?.published)) reasons.push('publish_executable');
    const expandingVisibility = form.visibility === 'public' && prev?.visibility !== 'public';
    if (expandingVisibility) reasons.push('visibility_public');
    const needsApproval = reasons.length > 0;
    const planSteps = (form.planSteps ?? []).map((s) => s.trim()).filter(Boolean);
    const visibility: AssetVisibility =
      form.visibility === 'public' ? 'public' : 'org';
    const businessScenarioId = form.businessScenarioId as BusinessScenarioId;
    const scenarioLabel = getBusinessScenarioMeta(businessScenarioId).label;
    // 空字符串 / 空数组不落库，避免前台把"已配置但为空"当成有内容而不再走兜底
    const clean = (v?: string) => v?.trim() || undefined;
    const cleanList = (values?: string[]) => {
      const result = Array.from(
        new Set((values ?? []).map((value) => value.trim()).filter(Boolean)),
      );
      return result.length ? result : undefined;
    };
    const environment = compactObject({
      platforms: cleanList(form.environment?.platforms),
      adaptationProcess: clean(form.environment?.adaptationProcess),
      usageModes: cleanList(form.environment?.usageModes),
      requirements: cleanList(form.environment?.requirements),
      configuration: cleanList(form.environment?.configuration),
      packageGuide: form.environment?.packageGuide,
      requiresCode: form.environment?.requiresCode,
      supportsAssistantImport: form.environment?.supportsAssistantImport,
    });
    const now = new Date().toISOString().slice(0, 10);

    upsertAgent(
      {
        ...form,
        id,
        name,
        caseAttachments: form.caseAttachments?.length ? form.caseAttachments : undefined,
        version: clean(form.version),
        versionSummary: clean(form.versionSummary),
        maintainer: clean(form.maintainer),
        demoUrl: clean(form.demoUrl),
        solutionDocUrl: clean(form.solutionDocUrl),
        installCommand: clean(form.installCommand),
        feedbackUrl: clean(form.feedbackUrl),
        environment,
        ownerDeptIds: cleanList(form.ownerDeptIds) as DeptId[] | undefined,
        ownerRegionIds: cleanList(form.ownerRegionIds) as RegionId[] | undefined,
        capabilityTypeIds: form.capabilityTypeIds?.length
          ? Array.from(new Set(form.capabilityTypeIds))
          : undefined,
        packageBlob: form.packageBlob,
        // 运营改过内容就刷新更新时间，右侧操作栏与 Agent Hub「更新时间」排序都读它
        createdAt: isNew ? now : (prev?.createdAt || form.createdAt),
        updatedAt: now,
        desc: form.desc.trim(),
        systemPrompt: form.systemPrompt?.trim() || '',
        demoPrompt: form.demoPrompt?.trim() || undefined,
        primarySkillId: form.primarySkillId || form.skillIds[0],
        planSteps: planSteps.length ? planSteps : undefined,
        category: prev?.category ?? 'office',
        bizLine: scenarioLabel,
        homeTag: prev?.homeTag ?? 'mkt',
        chatId: chatIdForBusinessScenario(businessScenarioId),
        businessScenarioId,
        author: creator,
        publisher: creatorEdited ? creator : prev?.publisher || creator,
        publisherUserId: form.publisherUserId || getCurrentUserId() || undefined,
        invokes: prev?.invokes ?? 0,
        icon: form.icon || prev?.icon || 'fa-robot',
        color: form.color || prev?.color || 'from-[#18181b] to-[#18181b]',
        avatarPresetId: form.avatarUrl
          ? undefined
          : form.avatarPresetId || DEFAULT_AGENT_AVATAR_PRESET_ID,
        avatarUrl: form.avatarUrl?.trim() || undefined,
        published: reasons.includes('publish_executable') ? false : form.published,
        visibility: expandingVisibility ? prev?.visibility ?? 'org' : visibility,
      },
      isNew,
    );
    materials.commit();
    onClose();
    if (needsApproval) {
      useAssetApprovalStore.getState().openApproval({
        kind: 'agent',
        reasons,
        assetId: id,
        assetName: name,
      });
      showToast('Agent 已保存，已进入上架审批' + shareSyncSaveHint());
    } else {
      showToast((form.published ? 'Agent 已保存' : 'Agent 已保存（草稿）') + shareSyncSaveHint());
    }
  };

  return (
    <CenterModal
      open
      elevate
      size="2xl"
      title={title}
      onClose={handleClose}
      actions={<ModalActions onCancel={handleClose} onSave={handleSave} />}
    >
      <div className="space-y-3 p-4 text-left sm:p-6">
        <div>
          <p className="text-[11px] font-semibold text-[#86868b]">数字员工形象</p>
          <p className="mb-1 text-[10px] text-[#86868b]">
            点击当前头像后选择系统形象，或上传自定义头像（PNG/JPG/WebP，≤512KB）
          </p>
          <div className="space-y-2">
            <button
              type="button"
              aria-label="更换数字员工形象"
              aria-expanded={avatarPickerOpen}
              aria-controls="agent-avatar-picker"
              onClick={() => setAvatarPickerOpen((open) => !open)}
              className="flex w-full items-center gap-3 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-left transition hover:border-zinc-300 hover:bg-zinc-50/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900/20"
            >
              <AgentPortrait
                agentId={form.id || 'new'}
                name={form.name || 'Agent'}
                icon={form.icon}
                avatarUrl={form.avatarUrl}
                avatarPresetId={form.avatarPresetId}
                size={52}
                className="rounded-2xl ring-1 ring-zinc-200"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-semibold text-zinc-800">
                  {form.avatarUrl
                    ? '自定义头像'
                    : AGENT_AVATAR_PRESETS.find((preset) => preset.id === form.avatarPresetId)
                        ?.label || '系统头像'}
                </span>
                <span className="mt-0.5 block text-[10px] text-zinc-500">
                  点击头像{avatarPickerOpen ? '收起选择' : '更换形象'}
                </span>
              </span>
              <i
                className={cn(
                  'fa-solid fa-chevron-down text-[10px] text-zinc-400 transition-transform',
                  avatarPickerOpen && 'rotate-180',
                )}
              />
            </button>
            {avatarPickerOpen ? (
              <div
                id="agent-avatar-picker"
                className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3"
              >
                <div className="grid grid-cols-5 gap-2 sm:grid-cols-10">
                  {AGENT_AVATAR_PRESETS.map((p) => {
                    const active = !form.avatarUrl && form.avatarPresetId === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        title={`${p.label} · ${p.hint}`}
                        aria-label={`选择${p.label}头像`}
                        aria-pressed={active}
                        onClick={() => {
                          setForm((current) => ({
                            ...current,
                            avatarPresetId: p.id,
                            avatarUrl: undefined,
                          }));
                          setAvatarPickerOpen(false);
                        }}
                        className={cn(
                          'flex flex-col items-center gap-1 rounded-xl border bg-white p-1.5 transition',
                          active
                            ? 'border-zinc-900 ring-1 ring-zinc-900'
                            : 'border-zinc-200 hover:border-zinc-300 hover:bg-zinc-50',
                        )}
                      >
                        <img
                          src={p.src}
                          alt={p.label}
                          className="h-9 w-9 rounded-full object-cover"
                        />
                        <span className="w-full truncate text-[9px] font-medium text-zinc-600">
                          {p.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="border-t border-zinc-200 pt-3">
                  <p className="mb-1.5 text-[10px] font-semibold text-zinc-500">上传自定义头像</p>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="block w-full text-[12px] text-zinc-600 file:mr-2 file:rounded-lg file:border-0 file:bg-zinc-900 file:px-3 file:py-1.5 file:text-[11px] file:font-semibold file:text-white"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      void readAvatarFile(file)
                        .then((dataUrl) => {
                          setForm((current) => ({
                            ...current,
                            avatarUrl: dataUrl,
                            avatarPresetId: undefined,
                          }));
                          setAvatarPickerOpen(false);
                          showToast('自定义头像已上传');
                        })
                        .catch((err: Error) => showToast(err.message || '上传失败'));
                    }}
                  />
                  {form.avatarUrl ? (
                    <button
                      type="button"
                      className="mt-2 text-[11px] font-medium text-zinc-500 hover:text-zinc-800"
                      onClick={() => {
                        setForm((current) => ({
                          ...current,
                          avatarUrl: undefined,
                          avatarPresetId:
                            current.avatarPresetId || DEFAULT_AGENT_AVATAR_PRESET_ID,
                        }));
                        setAvatarPickerOpen(false);
                      }}
                    >
                      清除上传，改用系统预设
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <FormField label="名称">
            <FormInput value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </FormField>
          <FormField label="创建人">
            <FormInput
              value={form.author ?? ''}
              placeholder={getCurrentUserName() || '当前用户'}
              onChange={(e) => setForm({ ...form, author: e.target.value })}
            />
          </FormField>
        </div>
        <FormField label="描述">
          <FormTextarea
            rows={2}
            value={form.desc}
            onChange={(e) => setForm({ ...form, desc: e.target.value })}
          />
        </FormField>
        <FormField
          label="业务场景分类"
          hint="与业务用户 MSS 集市视角对齐；决定场景专家归类"
        >
          <FormSelect
            value={form.businessScenarioId ?? ''}
            onChange={(e) =>
              setForm({
                ...form,
                businessScenarioId: (e.target.value || undefined) as
                  | BusinessScenarioId
                  | undefined,
              })
            }
          >
            <option value="">— 请选择业务场景 —</option>
            {businessOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </FormSelect>
        </FormField>
        <details className="rounded-xl border border-zinc-200 bg-zinc-50/60 px-3 py-2.5">
          <summary className="cursor-pointer text-[12px] font-semibold text-zinc-700">
            Agent Hub 展示与归属
          </summary>
          <div className="mt-3 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <p className="text-[11px] font-semibold text-[#86868b]">所属职能（可多选）</p>
                <p className="mb-1 text-[10px] text-[#86868b]">
                  详情顶部展示首项；Agent Hub 左侧筛选匹配全部归属
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {HQ_DEPTS.map((dept) => (
                    <label
                      key={dept.id}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-[12px] text-zinc-700"
                    >
                      <input
                        type="checkbox"
                        className="accent-claw-600"
                        checked={(form.ownerDeptIds ?? []).includes(dept.id)}
                        onChange={() => toggleOwnerDept(dept.id)}
                      />
                      {dept.label}
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <p className="text-[11px] font-semibold text-[#86868b]">所属区域（可多选）</p>
                <p className="mb-1 text-[10px] text-[#86868b]">
                  详情顶部展示首项；Agent Hub 左侧筛选匹配全部归属
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {REGIONS.map((region) => (
                    <label
                      key={region.id}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-[12px] text-zinc-700"
                    >
                      <input
                        type="checkbox"
                        className="accent-claw-600"
                        checked={(form.ownerRegionIds ?? []).includes(region.id)}
                        onChange={() => toggleOwnerRegion(region.id)}
                      />
                      {region.label}
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <div>
              <p className="text-[11px] font-semibold text-[#86868b]">能力类型</p>
              <p className="mb-1 text-[10px] text-[#86868b]">
                显示在详情顶部；可多选，未选择时按名称、描述和标签自动推断
              </p>
              <div className="mt-1 grid gap-2 sm:grid-cols-2">
                {AGENT_CAPABILITY_TYPES.map((type) => (
                  <label
                    key={type.id}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-[12px] text-zinc-700"
                  >
                    <input
                      type="checkbox"
                      className="accent-claw-600"
                      checked={(form.capabilityTypeIds ?? []).includes(type.id)}
                      onChange={() => toggleCapabilityType(type.id)}
                    />
                    <i className={cn('fa-solid w-3.5 text-[10px] text-zinc-400', type.icon)} />
                    {type.label}
                  </label>
                ))}
              </div>
            </div>
          </div>
        </details>
        <details className="rounded-xl border border-zinc-200 bg-zinc-50/60 px-3 py-2.5">
          <summary className="cursor-pointer text-[12px] font-semibold text-zinc-700">
            版本
          </summary>
          <div className="mt-3 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="当前版本">
                <FormInput
                  value={form.version ?? ''}
                  placeholder="V1.0"
                  onChange={(e) => setForm({ ...form, version: e.target.value })}
                />
              </FormField>
              <FormField label="维护团队">
                <FormInput
                  value={form.maintainer ?? ''}
                  placeholder="如 MSS 质量与运营"
                  onChange={(e) => setForm({ ...form, maintainer: e.target.value })}
                />
              </FormField>
            </div>
            <FormField label="版本说明" hint="展示在详情「版本」与右侧关键状态">
              <FormTextarea
                rows={2}
                placeholder="本版本新增能力、修复与适用范围变化"
                value={form.versionSummary ?? ''}
                onChange={(e) => setForm({ ...form, versionSummary: e.target.value })}
              />
            </FormField>
          </div>
        </details>
        <details className="rounded-xl border border-zinc-200 bg-zinc-50/60 px-3 py-2.5">
          <summary className="cursor-pointer text-[12px] font-semibold text-zinc-700">
            案例与方案包
          </summary>
          <div className="mt-3 space-y-3">
            <FormField
              label="案例与方案材料"
              hint="上传 PDF 或 PPTX。系统从文件正文提炼标签，供详情页展示。"
            >
              <div className="space-y-2">
                <input
                  type="file"
                  accept=".pdf,.pptx"
                  disabled={materials.uploadingCaseAttachment}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void materials.uploadCaseAttachment(file);
                  }}
                  className="block w-full text-[12px] file:mr-3 file:rounded-lg file:border-0 file:bg-zinc-900 file:px-3 file:py-1.5 file:text-[12px] file:font-medium file:text-white"
                />
                {materials.uploadingCaseAttachment ? (
                  <p className="text-[11px] text-zinc-500">
                    <i className="fa-solid fa-spinner fa-spin mr-1" />
                    正在上传并解析材料…
                  </p>
                ) : null}
                {(form.caseAttachments ?? []).map((attachment, index) => (
                  <div
                    key={`${attachment.blobId ?? attachment.name}-${index}`}
                    className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5"
                  >
                    <i
                      className={cn(
                        'text-[12px]',
                        attachment.kind === 'pdf'
                          ? 'fa-solid fa-file-pdf text-rose-500'
                          : 'fa-solid fa-file-powerpoint text-orange-500',
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-700">
                      {attachment.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => materials.removeAttachment(index)}
                      className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 transition hover:bg-rose-50 hover:text-rose-600"
                    >
                      移除
                    </button>
                  </div>
                ))}
              </div>
            </FormField>
          </div>
        </details>
        <FormField
          label="Agent 执行包"
          hint={`上传 ZIP（≤${PACKAGE_UPLOAD_MAX_LABEL}）。系统从包内材料提炼标签，可在详情页「文件」浏览或下载执行包。`}
        >
          <div className="space-y-2">
            <input
              type="file"
              accept=".zip,application/zip"
              disabled={materials.uploadingPackage}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void materials.uploadPackage(file);
              }}
              className="block w-full text-[12px] file:mr-3 file:rounded-lg file:border-0 file:bg-zinc-900 file:px-3 file:py-1.5 file:text-[12px] file:font-medium file:text-white"
            />
            {materials.uploadingPackage ? (
              <p className="text-[11px] text-zinc-500">
                <i className="fa-solid fa-spinner fa-spin mr-1" />
                正在上传并解析材料…
              </p>
            ) : null}
            {form.packageBlob ? (
              <div className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50/80 px-2.5 py-1.5">
                <i className="fa-solid fa-file-zipper text-[12px] text-zinc-500" />
                <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-700">
                  {form.packageBlob.name}
                </span>
                <span className="shrink-0 text-[11px] tabular-nums text-zinc-400">
                  {formatPackageSize(form.packageBlob.size)}
                </span>
                <button
                  type="button"
                  onClick={materials.removePackageBlob}
                  className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 transition hover:bg-rose-50 hover:text-rose-600"
                >
                  移除
                </button>
              </div>
            ) : null}
          </div>
        </FormField>
        <AgentRuntimeFields form={form} setForm={setForm} onClose={handleClose} />

            <div className="rounded-xl border border-zinc-200 px-3 py-2.5 space-y-2">
              <p className="text-[13px] font-semibold text-zinc-800">发布权限范围</p>
              <p className="text-[11px] text-zinc-500">
                部门可见：仅归属职能与登录用户部门匹配时可见；发布方与平台运营可管理全部。
                全部门可见：不区分登录用户所属部门，需通过审批。
              </p>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="agent-vis"
                  className="accent-claw-600"
                  checked={(form.visibility === 'public' ? 'public' : 'org') === 'org'}
                  onChange={() => setForm({ ...form, visibility: 'org' })}
                />
                <span className="text-[13px] font-medium text-zinc-800">
                  部门可见
                </span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="agent-vis"
                  className="accent-claw-600"
                  checked={(form.visibility === 'public' ? 'public' : 'org') === 'public'}
                  onChange={() => setForm({ ...form, visibility: 'public' })}
                />
                <span className="text-[13px] font-medium text-zinc-800">
                  全部门可见
                </span>
              </label>
            </div>

        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            className="accent-claw-600"
            checked={form.published}
            onChange={(e) => setForm({ ...form, published: e.target.checked })}
          />
          <span className="text-[13px]">提交上架审批（能力上架）</span>
        </label>

        <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-zinc-200/80 bg-zinc-50/80 px-3 py-2.5">
          <input
            type="checkbox"
            className="mt-0.5 accent-claw-600"
            checked={Boolean(form.featuredInDoTask)}
            onChange={(e) => setForm({ ...form, featuredInDoTask: e.target.checked })}
          />
          <span>
            <span className="block text-[13px] font-medium text-zinc-800">
              精选露出到「做任务 · 场景专家」
            </span>
            <span className="mt-0.5 block text-[11px] leading-snug text-zinc-500">
              {DO_TASK_FEATURED_HINT}
            </span>
          </span>
        </label>
      </div>
    </CenterModal>
  );
}
