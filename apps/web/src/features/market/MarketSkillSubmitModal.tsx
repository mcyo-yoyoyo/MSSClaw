/**
 * [INPUT]: 读当前成员、可选 Skill 来源和技能包解析结果。
 * [OUTPUT]: 导出 MarketSkillSubmitModal 供用户提报 Skill。
 * [POS]: 在 Skill Hub 保存运行方式与原包，并提报审批。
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
  SkillSourceField,
  SkillExecutionModeField,
} from '@/components/center/CenterFormFields';
import { OwnershipFormFields } from '@/components/center/OrgAssetFilters';
import {
  listVisibleBusinessScenarioCategories,
  type BusinessScenarioId,
} from '@/domain/businessScenarios';
import type { PrototypeSkillSeed } from '@/domain/prototype/types';
import type { AssetSourceType, DeptId, RegionId } from '@/domain/orgTaxonomy';
import {
  normalizeSkillVisibility,
  SKILL_VISIBILITY_OPTIONS,
  type SkillVisibility,
} from '@/domain/skillVisibility';
import { DEFAULT_SKILL_ACCENT } from '@/domain/skillAccent';
import { skillDisplayName, syncSkillZhPrimary } from '@/domain/skillDisplay';
import { parseSkillUpload } from '@/domain/skillExport';
import { requestSkillHubTags } from '@/api/skillHubTagApi';
import { skillHubSearchTerms, type SkillHubTags } from '@/domain/skillHubTags';
import { getCurrentUserId, getCurrentUserName } from '@/domain/currentUser';
import { useMarketplaceStore } from '@/stores/marketplaceStore';
import { useAssetApprovalStore } from '@/stores/assetApprovalStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useMarketFilterStore } from '@/stores/marketFilterStore';
import { cn } from '@/lib/utils';
import {
  PACKAGE_UPLOAD_MAX_LABEL,
  packageUploadSizeError,
} from '@/domain/packageUpload';
import { packageZipErrorMessage } from '@/domain/safeZip';
import { normalizePackageUploadFile, RAR_PACKAGE_ACCEPT } from '@/domain/rarUpload';
import {
  deleteWorkspaceBlob,
  isPackageUploadContextCurrent,
  uploadWorkspacePackage,
} from '@/api/blobApi';
import { requireLogin } from '@/stores/authGateStore';
import { evaluateAndPersistSkill } from '@/domain/skillEvaluation';

function slugCommand(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return base ? `skill-${base}` : `skill-${Date.now()}`;
}

/**
 * MSS 集市 · 提报场景技能
 * 对齐能力开发 Skill 上传（解析包 / 填基础信息），审批流与 SkillCenter 一致。
 */
export function MarketSkillSubmitModal({
  open,
  onClose,
  onLoginReplay,
}: {
  open: boolean;
  onClose: () => void;
  onLoginReplay?: () => void;
}) {
  const user = useSessionStore((s) => s.user);
  const isAuthenticated = useSessionStore((s) => s.isAuthenticated);
  const saveSkillNow = useMarketplaceStore((s) => s.saveSkillNow);
  const upsertSkill = useMarketplaceStore((s) => s.upsertSkill);
  const showToast = useMarketplaceStore((s) => s.showToast);
  const businessFilter = useMarketFilterStore((s) => s.businessFilter);
  const fileRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [command, setCommand] = useState('');
  const [instructions, setInstructions] = useState('');
  const [businessId, setBusinessId] = useState<BusinessScenarioId | ''>('');
  const [sourceType, setSourceType] = useState<AssetSourceType>();
  const [ownerDeptIds, setOwnerDeptIds] = useState<DeptId[]>([]);
  const [ownerRegionId, setOwnerRegionId] = useState<RegionId | null>(null);
  const [visibility, setVisibility] = useState<SkillVisibility>('org');
  const [executionMode, setExecutionMode] = useState<PrototypeSkillSeed['executionMode']>('prompt');
  const [callable, setCallable] = useState(false);
  const [featured, setFeatured] = useState(false);
  const [packName, setPackName] = useState<string | null>(null);
  const [packageFile, setPackageFile] = useState<File | null>(null);
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [parsedExtra, setParsedExtra] = useState<Partial<PrototypeSkillSeed> | null>(null);

  useEffect(() => {
    if (!open) return;
    setName('');
    setDesc('');
    setCommand('');
    setInstructions('');
    setBusinessId(businessFilter === 'all' ? '' : businessFilter);
    setSourceType(undefined);
    // 归属职能 / 区域不再按登录人预填：提报的技能未必属于本人所在职能，
    // 预填会被当成已确认的选择而直接提交
    setOwnerDeptIds([]);
    setOwnerRegionId(null);
    setVisibility('org');
    setExecutionMode('prompt');
    setCallable(false);
    setFeatured(false);
    setPackName(null);
    setPackageFile(null);
    setParsedExtra(null);
    setParsing(false);
    setSubmitting(false);
  }, [open, user, businessFilter]);

  useEffect(() => {
    if (!open || isAuthenticated) return;
    onClose();
    requireLogin('submit-skill', onLoginReplay);
  }, [isAuthenticated, onClose, onLoginReplay, open]);

  if (!open || !isAuthenticated) return null;

  const applyParsed = (parsed: PrototypeSkillSeed, fileLabel: string) => {
    setName(parsed.nameZh || parsed.name || '');
    setDesc(parsed.descZh || parsed.desc || '');
    setCommand(parsed.command || '');
    setInstructions(parsed.instructions || '');
    if (parsed.businessScenarioId) setBusinessId(parsed.businessScenarioId);
    if (parsed.executionMode) setExecutionMode(parsed.executionMode);
    if (typeof parsed.callable === 'boolean') setCallable(parsed.callable);
    const parsedFeatured = parsed.featuredInMssMarket ?? parsed.featuredInDoTask;
    if (typeof parsedFeatured === 'boolean') setFeatured(parsedFeatured);
    setParsedExtra({
      nameEn: parsed.nameEn,
      descEn: parsed.descEn,
      tags: parsed.tags,
      searchKeywords: parsed.searchKeywords,
      planSteps: parsed.planSteps,
      version: parsed.version,
      icon: parsed.icon,
      accentColor: parsed.accentColor,
    });
    setPackName(fileLabel);
    showToast(`已解析 Skill 包「${fileLabel}」，请确认信息后提交审批`);
  };

  const handleUpload = async (file: File | null) => {
    if (!file) return;
    setPackageFile(null);
    const sizeError = packageUploadSizeError(file);
    if (sizeError) {
      showToast(sizeError);
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setParsing(true);
    try {
      // RAR 先转成 ZIP，解析与原包留档都用转换后的文件
      const upload = await normalizePackageUploadFile(file);
      const items = await parseSkillUpload(upload);
      if (!items[0]) {
        showToast('未能识别标准 Skill 包（支持 .skill.zip / .rar / SKILL.md / JSON）');
        return;
      }
      applyParsed(items[0], file.name);
      setPackageFile(upload.name.toLowerCase().endsWith('.zip') ? upload : null);
    } catch (error) {
      showToast(packageZipErrorMessage(error, 'Skill 包解析失败，请检查格式'));
    } finally {
      setParsing(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (parsing) {
      showToast('Skill 包仍在解析，请稍候');
      return;
    }
    const nameZh = name.trim();
    if (!nameZh) {
      showToast('请填写技能名称，或先上传 Skill 包');
      return;
    }
    if (!businessId) {
      showToast('请选择业务场景');
      return;
    }
    if (visibility === 'org' && ownerDeptIds.length === 0) {
      showToast('选择“部门可见”时，请选择一个应用领域');
      return;
    }

    if (executionMode !== 'prompt' && !packageFile) {
      showToast('请上传该运行方式所需的 Skill 包');
      return;
    }
    const userName = getCurrentUserName() || user?.name || '业务用户';
    const userId = getCurrentUserId() || user?.id;
    const id = `skill-submit-${Date.now()}`;
    const cmd = (command.trim() || slugCommand(nameZh)).replace(/^\//, '');
    const descZh = desc.trim() || '业务提报场景技能（待运营完善）';
    let packageBlob: PrototypeSkillSeed['packageBlob'];
    let uploadedPackage: Awaited<ReturnType<typeof uploadWorkspacePackage>> | undefined;

    if (packageFile) {
      setSubmitting(true);
      try {
        const uploaded = await uploadWorkspacePackage(packageFile);
        uploadedPackage = uploaded;
        if (!isPackageUploadContextCurrent(uploaded)) {
          void deleteWorkspaceBlob(uploaded).catch(() => undefined);
          uploadedPackage = undefined;
          showToast('API 配置已变更，请重新提交');
          setSubmitting(false);
          return;
        }
        packageBlob = {
          id: uploaded.id,
          url: uploaded.url,
          name: uploaded.name,
          size: uploaded.size,
          uploadedAt: new Date().toISOString(),
        };
      } catch {
        showToast('Skill 原包留档失败，请检查登录状态或后端连接后重试');
        setSubmitting(false);
        return;
      }
    }

    let hubTags: SkillHubTags | undefined;
    try {
      hubTags = await requestSkillHubTags({
        name: nameZh,
        description: [descZh, parsedExtra?.descEn].filter(Boolean).join('\n'),
        instructions,
      });
    } catch (error) {
      showToast(error instanceof Error && error.message ? error.message : '模型未能提炼标签，提报不带自动标签');
    }

    try {
      const stamp = new Date().toISOString();
      let draft = syncSkillZhPrimary({
        id,
        name: nameZh,
        nameZh,
        nameEn: parsedExtra?.nameEn?.trim() || '',
        desc: descZh,
        descZh,
        descEn: parsedExtra?.descEn?.trim() || '',
        category: 'office',
        command: cmd,
        version: parsedExtra?.version?.trim() || '1.0.0',
        connector: '',
        author: userName,
        publisher: userName,
        publisherUserId: userId || undefined,
        published: false,
        invokes: 0,
        icon: parsedExtra?.icon || 'fa-cube',
        accentColor: parsedExtra?.accentColor || DEFAULT_SKILL_ACCENT,
        tags: [...(parsedExtra?.tags ?? []), '提报'].filter(Boolean),
        hubTags,
        searchKeywords: skillHubSearchTerms(hubTags),
        instructions: instructions.trim() || undefined,
        planSteps: parsedExtra?.planSteps ?? [],
        packageBlob,
        sourceType,
        visibility,
        ownerDeptIds: ownerDeptIds.slice(0, 1),
        ownerRegionId,
        homepageUrl: undefined,
        businessScenarioId: businessId,
        executionMode,
        callable,
        // 新配置只写 Skill Hub 精选字段；featuredInDoTask 仅保留旧数据读取兼容。
        featuredInMssMarket: featured,
        createdAt: stamp,
        ...(packageBlob ? { contentUpdatedAt: stamp } : {}),
        updatedAt: stamp,
        updatedBy: userName,
      } as PrototypeSkillSeed);

      draft = syncSkillZhPrimary(draft);
      if (executionMode === 'agent' || executionMode === 'script') {
        const result = await saveSkillNow(draft, true);
        if (!result.synced) throw new Error(result.detail || '无法保存 Skill，请检查后端连接');
      } else {
        upsertSkill(draft, true);
      }
      void evaluateAndPersistSkill(draft, (status, report) => {
        if (status === 'started') showToast('技能已提交，正在自动生成 TRACE 评测报告…');
        else if (status === 'completed') {
          showToast(
            `评测完成：${report?.overallScore.toFixed(1) ?? '—'}/5 · ${report?.source === 'hybrid' ? '模型 + 规则' : '规则评测'}`,
          );
        } else showToast('评测服务暂不可用，技能已保存，可稍后重试评测');
      });
      // upsert 成功后 packageBlob 已被新 Skill 引用，不再属于临时资源。
      uploadedPackage = undefined;
      onClose();
      useAssetApprovalStore.getState().openApproval({
        kind: 'skill',
        assetId: id,
        assetName: skillDisplayName(draft),
        reasons: ['publish_executable'],
      });
      showToast('技能已提报，进入发布审批');
    } catch (error) {
      if (uploadedPackage) {
        void deleteWorkspaceBlob(uploadedPackage).catch(() => undefined);
      }
      setSubmitting(false);
      showToast(error instanceof Error ? error.message : '技能提报失败，请重试');
    }
  };

  const handleClose = () => {
    if (submitting) {
      showToast('Skill 原包正在上传，请稍候');
      return;
    }
    onClose();
  };

  return (
    <CenterModal
      open
      title="提报场景技能"
      onClose={handleClose}
      size="lg"
      actions={
        <ModalActions
          onCancel={handleClose}
          onSave={() => void handleSubmit()}
          saveLabel={submitting ? '正在上传…' : '提交审批'}
        />
      }
    >
      <div className="space-y-3 text-left">
        <p className="text-[11px] leading-relaxed text-zinc-500">
          对齐能力开发「Skill 上传」：可上传标准 Skill 包自动解析，或手工填写。提交后进入「业务主管 →
          MSS 质量与运营」审批；终审通过后发布到前台。可调用控制在线运行，精选仅控制 AI工具Hub
          中 Skill Hub 的「精选推荐」，均不影响是否提审。
        </p>

        <div
          className={cn(
            'rounded-xl border border-dashed px-3 py-3',
            packName ? 'border-emerald-300 bg-emerald-50/50' : 'border-zinc-200 bg-zinc-50/80',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[12px] font-semibold text-zinc-800">上传 Skill 包（推荐）</p>
              <p className="mt-0.5 text-[11px] text-zinc-500">
                支持 .skill.zip / .rar / SKILL.md / JSON（用户提报≤{PACKAGE_UPLOAD_MAX_LABEL}）
              </p>
              {packName ? (
                <p className="mt-1 truncate text-[11px] font-medium text-emerald-700">
                  已解析：{packName}
                </p>
              ) : null}
              <p className="mt-1 text-[10px] text-zinc-400">提交后自动生成 TRACE 五维评测报告</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept={`.zip,.skill,.md,.json,${RAR_PACKAGE_ACCEPT},application/zip,text/markdown,application/json`}
                className="hidden"
                onChange={(e) => void handleUpload(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                disabled={parsing || submitting}
                onClick={() => fileRef.current?.click()}
                className="rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
              >
                {parsing ? '解析中…' : packName ? '重新上传' : '选择文件'}
              </button>
            </div>
          </div>
        </div>

        <SkillExecutionModeField value={executionMode} onChange={setExecutionMode} />
        <FormField label="技能名称">
          <FormInput
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="中文展示名"
          />
        </FormField>
        <FormField label="场景说明">
          <FormTextarea
            rows={2}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="适用场景与价值"
          />
        </FormField>
        <FormField label="调用命令（可选）">
          <FormInput
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder="留空将按名称自动生成"
          />
        </FormField>
        <FormField label="Skill 正文 / 指令（可选）">
          <FormTextarea
            rows={4}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="上传包通常已带正文；也可在此补充"
          />
        </FormField>
        <FormField label="业务场景">
          <FormSelect
            value={businessId}
            onChange={(e) => setBusinessId(e.target.value as BusinessScenarioId | '')}
          >
            <option value="">—请选择业务场景—</option>
            {listVisibleBusinessScenarioCategories().map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </FormSelect>
        </FormField>
        <div className="rounded-xl border border-zinc-200 bg-zinc-50/80 px-3 py-2.5 space-y-3">
          <p className="text-[12px] font-semibold text-zinc-800">发布配置</p>
          <label className="flex cursor-pointer items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 accent-claw-600"
              checked={callable}
              onChange={(e) => setCallable(e.target.checked)}
            />
            <span>
              <span className="block text-[13px] font-medium text-zinc-800">上架可调用</span>
              <span className="mt-0.5 block text-[11px] text-zinc-500">
                终审发布后允许在线调用；未勾选仍可在前台浏览和下载。
              </span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 accent-claw-600"
              checked={featured}
              onChange={(e) => setFeatured(e.target.checked)}
            />
            <span>
              <span className="block text-[13px] font-medium text-zinc-800">精选</span>
              <span className="mt-0.5 block text-[11px] text-zinc-500">
                仅控制 AI工具Hub → Skill Hub 的「精选推荐」分组；不影响发布审批、普通列表展示和在线调用。
              </span>
            </span>
          </label>
        </div>
        <SkillSourceField value={sourceType} onChange={setSourceType} />
        <OwnershipFormFields
          deptLabel="应用领域"
          regionLabel="应用区域"
          singleDept
          singleDeptHint={visibility === 'org' ? '单选 · 部门可见时必选' : '单选 · 用于资产归属'}
          ownerDeptIds={ownerDeptIds}
          ownerRegionId={ownerRegionId}
          visibility={visibility}
          visibilityOptions={SKILL_VISIBILITY_OPTIONS}
          onChange={(patch) => {
            if (patch.ownerDeptIds) setOwnerDeptIds(patch.ownerDeptIds as DeptId[]);
            if (patch.ownerRegionId !== undefined) {
              setOwnerRegionId(patch.ownerRegionId as RegionId | null);
            }
            if (patch.visibility) {
              setVisibility(normalizeSkillVisibility(patch.visibility, 'org'));
            }
          }}
        />
      </div>
    </CenterModal>
  );
}
