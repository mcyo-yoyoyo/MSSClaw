/**
 * [INPUT]: 读取 Skill 目录、归档包和审批状态。
 * [OUTPUT]: 导出 SkillEditorModal 供单个 Skill 编辑与提报。
 * [POS]: 维护 Skill 来源、运行方式、文件包和版本。保存后确认审批写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { archiveSkillVersion } from '@/domain/skillVersionArchive';
import { resolveSkillContentUpdatedAt } from '@/domain/contentBadges';
import { skillDownloadUrl } from '@/domain/skillDownload';
import { useEffect, useRef, useState } from 'react';
import { SkillHubTagEditor } from '@/components/center/SkillHubTagFields';
import { CenterModal } from '@/components/center/CenterShell';
import {
  FormField,
  FormInput,
  FormSelect,
  FormTextarea,
  SkillSourceField,
  SkillExecutionModeField,
} from '@/components/center/CenterFormFields';
import type { PrototypeSkillSeed } from '@/domain/prototype/types';
import type { DeptId, RegionId } from '@/domain/orgTaxonomy';
import { HQ_DEPTS, REGIONS } from '@/domain/orgTaxonomy';
import {
  getSkillVisibilityLabel,
  normalizeSkillVisibility,
  SKILL_VISIBILITY_LABELS,
  type SkillVisibility,
} from '@/domain/skillVisibility';
import { DEFAULT_SKILL_ACCENT } from '@/domain/skillAccent';
import { cn } from '@/lib/utils';
import {
  listVisibleBusinessScenarioCategories,
  type BusinessScenarioId,
} from '@/domain/businessScenarios';
import {
  deleteUploadedWorkspaceBlob,
  isWorkspaceBlobUploadContextCurrent,
  storeImageDataUrl,
  type UploadedWorkspaceBlob,
  uploadWorkspaceBlob,
  uploadWorkspaceOpsPackage,
} from '@/api/blobApi';
import type { PortalCasePreviewFile } from '@/domain/prototype/portalContent';
import {
  resolveSkillBusinessScenario,
  resolveSkillFeaturedInMssMarket,
} from '@/domain/skillBusinessScenarios';
import {
  getCurrentDeptIds,
  getCurrentPlatformRole,
  getCurrentRegionId,
  getCurrentUserId,
  getCurrentUserName,
  isSystemAdmin,
} from '@/domain/currentUser';
import { getVisibleHomeDepts, getVisibleHomeRegions } from '@/domain/rolePerspective';
import { parseSkillUpload } from '@/domain/skillExport';
import { requestSkillHubTags } from '@/api/skillHubTagApi';
import {
  readSkillHubTags,
  skillHubSearchTerms,
  toggleSkillHubTag,
  type SkillHubTagField,
  type SkillHubTags,
} from '@/domain/skillHubTags';
import { skillDisplayName, syncSkillZhPrimary } from '@/domain/skillDisplay';
import type { AssetApprovalReason } from '@/domain/assetApproval';
import { assertSkillScanAllowsApproval } from '@/domain/skillSecurityScan';
import { useMarketplaceStore } from '@/stores/marketplaceStore';
import { useAssetApprovalStore } from '@/stores/assetApprovalStore';
import { shareSyncSaveHint } from '@/domain/shareSync';
import { SkillAvatar } from '@/components/brand/SkillAvatar';
import { formatPackageSize } from '@/domain/packageUpload';
import { packageZipErrorMessage } from '@/domain/safeZip';
import {
  isRarPackageName,
  normalizePackageUploadFile,
  RAR_PACKAGE_ACCEPT,
} from '@/domain/rarUpload';
import { useTemporaryWorkspaceBlobs } from '@/hooks/useTemporaryWorkspaceBlobs';
import { evaluateAndPersistSkill } from '@/domain/skillEvaluation';

const ICON_MAX_BYTES = 512 * 1024;
const CASE_ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024;
const PDF_MIME_TYPE = 'application/pdf';
const PPTX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';

function readSkillIconFile(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (file.size > ICON_MAX_BYTES) {
      reject(new Error('头像请小于 512KB'));
      return;
    }
    if (!file.type.startsWith('image/')) {
      reject(new Error('请选择图片文件'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  }).then((dataUrl) => storeImageDataUrl(file, dataUrl));
}

type EditorTarget = string | 'new' | null;
type WizardStep = 0 | 1 | 2 | 3;
type SavedSkillApproval = { recordId: string; assetId: string; assetName: string; reasons: AssetApprovalReason[] };

function emptySkill(): PrototypeSkillSeed {
  const name = getCurrentUserName() || 'Mcyo';
  const stamp = new Date().toISOString();
  return {
    id: '',
    name: '',
    desc: '',
    nameZh: '',
    nameEn: '',
    descZh: '',
    descEn: '',
    category: 'office',
    command: '',
    author: name,
    publisher: name,
    publisherUserId: getCurrentUserId() || undefined,
    version: '1.0.0',
    connector: '',
    published: false,
    callable: false,
    featuredInMssMarket: false,
    invokes: 0,
    icon: 'fa-cube',
    accentColor: DEFAULT_SKILL_ACCENT,
    tags: [],
    searchKeywords: [],
    instructions: '',
    planSteps: [],
    usageNotes: '',
    cases: [],
    caseAttachments: [],
    packageBlob: undefined,
    envInfo: {
      dependencies: '',
      framework: '',
      runtimeVersion: '',
      hardwareNetwork: '',
    },
    createdAt: stamp,
    updatedAt: stamp,
    updatedBy: name,
    visibility: 'org',
    ownerDeptIds: getCurrentDeptIds().slice(0, 1),
    ownerRegionId: getCurrentRegionId(),
    homepageUrl: '',
  };
}

function normalizeSkillForm(skill: PrototypeSkillSeed): PrototypeSkillSeed {
  const base = { ...emptySkill(), ...skill };
  const featured = resolveSkillFeaturedInMssMarket(skill);
  const hasSingleRegion = Object.prototype.hasOwnProperty.call(skill, 'ownerRegionId');
  const legacyRegion = Array.isArray(skill.ownerRegionIds) ? skill.ownerRegionIds[0] : undefined;
  const rawOwnerRegionId = hasSingleRegion ? skill.ownerRegionId : legacyRegion;
  const ownerRegionId =
    rawOwnerRegionId && rawOwnerRegionId !== '不限区域' ? rawOwnerRegionId : null;
  return {
    ...base,
    nameZh: skill.nameZh || skill.name || '',
    nameEn: skill.nameEn || '',
    descZh: skill.descZh || skill.desc || '',
    descEn: skill.descEn || '',
    tags: Array.isArray(skill.tags) ? skill.tags : [],
    searchKeywords: Array.isArray(skill.searchKeywords) ? skill.searchKeywords : [],
    hubTags: readSkillHubTags(skill.hubTags),
    instructions: skill.instructions ?? '',
    planSteps: Array.isArray(skill.planSteps) ? skill.planSteps : [],
    usageNotes: skill.usageNotes ?? '',
    cases: Array.isArray(skill.cases) ? skill.cases : [],
    caseAttachments: Array.isArray(skill.caseAttachments) ? skill.caseAttachments : [],
    packageBlob: skill.packageBlob,
    envInfo: {
      dependencies: skill.envInfo?.dependencies ?? '',
      framework: skill.envInfo?.framework ?? '',
      runtimeVersion: skill.envInfo?.runtimeVersion ?? '',
      hardwareNetwork: skill.envInfo?.hardwareNetwork ?? '',
    },
    createdAt: skill.createdAt,
    contentUpdatedAt: skill.contentUpdatedAt,
    updatedAt: skill.updatedAt,
    updatedBy: skill.updatedBy,
    ownerDeptIds: Array.isArray(skill.ownerDeptIds)
      ? skill.ownerDeptIds
      : getCurrentDeptIds().slice(0, 1),
    // 显式 null 表示“不限区域”；仅在单值字段缺失时兼容历史多区域数据。
    ownerRegionId,
    ownerRegionIds: ownerRegionId
      ? (skill.ownerRegionIds?.[0] === ownerRegionId ? skill.ownerRegionIds : [ownerRegionId])
      : [],
    visibility: normalizeSkillVisibility(skill.visibility, 'public'),
    published: Boolean(skill.published),
    callable: typeof skill.callable === 'boolean' ? skill.callable : Boolean(skill.published),
    featuredInMssMarket: featured,
    businessScenarioId: resolveSkillBusinessScenario(skill) ?? undefined,
    accentColor: skill.accentColor || DEFAULT_SKILL_ACCENT,
    iconUrl: skill.iconUrl,
  };
}

const STEPS = [
  { id: 0 as const, label: '上传解析' },
  { id: 1 as const, label: '身份信息' },
  { id: 2 as const, label: '范围标签' },
  { id: 3 as const, label: '发布审批' },
];

interface SkillEditorModalProps {
  target: EditorTarget;
  onClose: () => void;
}

export function SkillEditorModal({ target, onClose }: SkillEditorModalProps) {
  const { skills, saveSkillNow, showToast } = useMarketplaceStore();
  const temporaryPackageBlobs = useTemporaryWorkspaceBlobs(target);
  const [form, setForm] = useState<PrototypeSkillSeed>(emptySkill());
  const [uploadingCase, setUploadingCase] = useState(false);
  const caseUploadGenerationRef = useRef(0);
  const caseAttachmentUploadsRef = useRef(new Map<string, UploadedWorkspaceBlob>());
  const [uploadingPackage, setUploadingPackage] = useState(false);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<SavedSkillApproval | null>(null);
  const [approvalError, setApprovalError] = useState('');
  const [step, setStep] = useState<WizardStep>(0);
  const [packName, setPackName] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showSecondaryTags, setShowSecondaryTags] = useState(false);
  const [recognizingTags, setRecognizingTags] = useState(false);
  const tagRequestRef = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);

  const isNew = target === 'new';
  const platformRole = getCurrentPlatformRole();
  const isPlatformOps = isSystemAdmin(platformRole);
  const selectableDepts = getVisibleHomeDepts(
    { deptIds: getCurrentDeptIds(), regionId: getCurrentRegionId() },
    platformRole,
  );
  const selectableRegions = getVisibleHomeRegions(
    { deptIds: getCurrentDeptIds(), regionId: getCurrentRegionId() },
    platformRole,
  );

  useEffect(() => {
    setPendingApproval(null);
    setApprovalError('');
    caseUploadGenerationRef.current += 1;
    for (const uploaded of caseAttachmentUploadsRef.current.values()) {
      void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
    }
    caseAttachmentUploadsRef.current.clear();
    setUploadingCase(false);
    setParsing(false);
    setUploadingPackage(false);
    return () => {
      caseUploadGenerationRef.current += 1;
      for (const uploaded of caseAttachmentUploadsRef.current.values()) {
        void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
      }
      caseAttachmentUploadsRef.current.clear();
    };
  }, [target]);

  useEffect(() => {
    if (!target || savingRef.current || pendingApproval) return;
    tagRequestRef.current += 1;
    setRecognizingTags(false);
    setShowSecondaryTags(false);
    if (target === 'new') {
      setForm(emptySkill());
      setStep(0);
      setPackName(null);
      setShowAdvanced(false);
      return;
    }
    const existing = skills.find((s) => s.id === target);
    const normalized = existing ? normalizeSkillForm(existing) : emptySkill();
    setForm(normalized);
    setStep(1);
    setPackName(null);
    setShowAdvanced(false);
  }, [target, skills, pendingApproval]);

  if (!target) return null;

  const applyParsed = (parsed: PrototypeSkillSeed, fileLabel: string) => {
    temporaryPackageBlobs.discard(form.packageBlob);
    const merged = normalizeSkillForm({
      ...emptySkill(),
      ...parsed,
      id: '',
      published: false,
      visibility: 'org',
      ownerDeptIds: form.ownerDeptIds?.length
        ? form.ownerDeptIds.slice(0, 1)
        : getCurrentDeptIds().slice(0, 1),
      ownerRegionId: form.ownerRegionId ?? null,
      publisher: getCurrentUserName() || parsed.publisher,
      publisherUserId: getCurrentUserId() || undefined,
    });
    setForm({ ...merged, hubTags: undefined, searchKeywords: [] });
    setPackName(fileLabel);
    setStep(1);
    showToast(`已解析 Skill 包「${fileLabel}」，正在用模型提炼标签`);
    void runModelTags(merged);
  };

  /**
   * 把 zip 原包存进 blob 并写入 packageBlob，供详情页「文件」解压成目录树。
   * 返回是否成功，调用方据此决定提示文案。
   */
  const storePackageBlob = async (
    file: File,
    expectedGeneration = temporaryPackageBlobs.currentGeneration(),
  ): Promise<boolean> => {
    const replacedPackageBlob = form.packageBlob;
    setUploadingPackage(true);
    try {
      const uploaded = await uploadWorkspaceOpsPackage(file);
      if (!temporaryPackageBlobs.trackUploaded(uploaded, expectedGeneration)) {
        return false;
      }
      temporaryPackageBlobs.discard(replacedPackageBlob);
      setForm((f) => ({
        ...f,
        packageBlob: {
          id: uploaded.id,
          url: uploaded.url,
          name: uploaded.name,
          size: uploaded.size,
          uploadedAt: new Date().toISOString(),
        },
      }));
      return true;
    } catch {
      return false;
    } finally {
      if (temporaryPackageBlobs.isCurrent(expectedGeneration)) {
        setUploadingPackage(false);
      }
    }
  };

  const handleUpload = async (file: File | null) => {
    if (!file) return;
    const uploadGeneration = temporaryPackageBlobs.currentGeneration();
    setParsing(true);
    try {
      // RAR 先转成 ZIP，解析与原包留档都用转换后的文件
      const upload = await normalizePackageUploadFile(file, {
        maxCompressedBytes: null,
        maxEntries: null,
        maxFiles: null,
      });
      const items = await parseSkillUpload(upload, {
        maxCompressedBytes: null,
        maxEntries: null,
        maxFiles: null,
      });
      if (!temporaryPackageBlobs.isCurrent(uploadGeneration)) return;
      if (!items[0]) {
        showToast('未能识别标准 Skill 包（支持 .skill.zip / .rar / SKILL.md / JSON）');
        return;
      }
      applyParsed(items[0], file.name);
      // 提报时上传的 zip 同时留档为原包，用户不必到高级项里再传一次
      if (upload.name.toLowerCase().endsWith('.zip')) {
        const ok = await storePackageBlob(upload, uploadGeneration);
        if (!temporaryPackageBlobs.isCurrent(uploadGeneration)) return;
        showToast(
          ok
            ? upload === file
              ? '已解析并留档 Skill 原包'
              : '已解析并留档 Skill 原包（RAR 已转为 ZIP）'
            : '已解析，但原包留档失败（详情页将无文件树）',
        );
      }
    } catch (error) {
      if (temporaryPackageBlobs.isCurrent(uploadGeneration)) {
        showToast(packageZipErrorMessage(error, 'Skill 包解析失败，请检查格式'));
      }
    } finally {
      if (temporaryPackageBlobs.isCurrent(uploadGeneration)) {
        setParsing(false);
        if (fileRef.current) fileRef.current.value = '';
      }
    }
  };

  const runModelTags = async (skill: PrototypeSkillSeed, previous?: SkillHubTags) => {
    const generation = ++tagRequestRef.current;
    setRecognizingTags(true);
    try {
      const hubTags = await requestSkillHubTags({
        name: skill.nameZh || skill.name,
        description: skill.descZh || skill.desc,
        instructions: skill.instructions,
        previous,
      });
      if (generation !== tagRequestRef.current) return;
      setForm((current) => ({ ...current, hubTags, searchKeywords: skillHubSearchTerms(hubTags) }));
      setShowSecondaryTags(false);
      showToast('已用模型从 Skill.md 提炼标签');
    } catch (error) {
      if (generation !== tagRequestRef.current) return;
      showToast(error instanceof Error && error.message ? error.message : '模型未能提炼标签');
    } finally {
      if (generation === tagRequestRef.current) setRecognizingTags(false);
    }
  };

  const refreshKeywords = () => {
    if (recognizingTags) return;
    void runModelTags(form, form.hubTags);
  };

  const toggleHubTag = (field: SkillHubTagField, label: string) => {
    const hubTags = toggleSkillHubTag(form.hubTags, field, label, getCurrentUserName() || '创建人');
    setForm({ ...form, hubTags, searchKeywords: skillHubSearchTerms(hubTags) });
  };

  const handleClose = () => {
    if (savingRef.current) return;
    caseUploadGenerationRef.current += 1;
    for (const uploaded of caseAttachmentUploadsRef.current.values()) {
      void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
    }
    caseAttachmentUploadsRef.current.clear();
    setUploadingCase(false);
    temporaryPackageBlobs.finish();
    onClose();
  };

  const removePackageBlob = () => {
    temporaryPackageBlobs.discard(form.packageBlob);
    setForm((current) => ({ ...current, packageBlob: undefined }));
  };

  const validateStep = (s: WizardStep): boolean => {
    if (s === 1) {
      const zh = (form.nameZh || form.name || '').trim();
      if (form.executionMode && form.executionMode !== 'prompt' && !form.packageBlob?.id) {
        showToast('请上传该运行方式所需的 Skill 包');
        return false;
      }
      if (!zh) {
        showToast('请填写中文名称');
        return false;
      }
      return true;
    }
    if (s === 2) {
      if (!form.businessScenarioId) {
        showToast('请选择业务场景分类');
        return false;
      }
      const visibility = normalizeSkillVisibility(form.visibility, 'org');
      if (visibility === 'org' && !form.ownerDeptIds?.length) {
        showToast('选择“部门可见”时，请选择一个应用领域');
        return false;
      }
      if (!(form.ownerDeptIds?.length || form.ownerRegionId)) {
        showToast('请至少选择应用领域或应用区域（用于资产归属）');
        return false;
      }
      if (!isPlatformOps) {
        const depts = form.ownerDeptIds ?? [];
        if (depts.some((d) => !selectableDepts.includes(d))) {
          showToast('能力开发仅能归属本人组织职能，不可跨部门创建');
          return false;
        }
        if (form.ownerRegionId && !selectableRegions.includes(form.ownerRegionId)) {
          showToast('能力开发仅能归属本人组织区域');
          return false;
        }
      }
      return true;
    }
    return true;
  };

  const goNext = () => {
    if (!validateStep(step)) return;
    if (step < 3) setStep((step + 1) as WizardStep);
  };

  const submitSavedApproval = async (approval: SavedSkillApproval) => {
    setApprovalError('');
    try {
      const { recordId, assetId, assetName, reasons } = approval;
      await useAssetApprovalStore.getState().openApproval({ kind: 'skill', assetId, assetName, reasons }, recordId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : '请检查网络连接';
      setApprovalError(`Skill 已保存，审批提交未确认（${detail}）。请重试审批。`);
      return;
    }
    onClose();
    showToast(
      (approval.reasons.includes('publish_executable')
        ? '技能已提交发布审批，终审通过后前台展示'
        : '技能变更已提交审批，审批期间保持现有上架状态') + shareSyncSaveHint(),
    );
  };

  const saveDraft = async () => {
    if (form.downloadUrl?.trim() && !skillDownloadUrl(form.downloadUrl)) {
      showToast('下载链接请填写有效的 HTTP/HTTPS 地址（最多 2048 字符）');
      return;
    }
    if (uploadingPackage || uploadingCase || parsing || recognizingTags) {
      showToast(recognizingTags ? '标签还在用模型提炼，请稍候' : uploadingCase ? '样例附件正在上传，请稍候' : '技能包正在解析或上传，请稍候');
      return;
    }
    const attachedBlobIds = new Set(
      (form.caseAttachments ?? []).map((attachment) => attachment.blobId).filter(Boolean),
    );
    const staleAttachmentIds = [...caseAttachmentUploadsRef.current]
      .filter(
        ([blobId, uploaded]) =>
          attachedBlobIds.has(blobId) &&
          !isWorkspaceBlobUploadContextCurrent(uploaded),
      )
      .map(([blobId]) => blobId);
    if (staleAttachmentIds.length) {
      const staleIds = new Set(staleAttachmentIds);
      staleAttachmentIds.forEach((blobId) => {
        const uploaded = caseAttachmentUploadsRef.current.get(blobId);
        caseAttachmentUploadsRef.current.delete(blobId);
        if (uploaded) void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
      });
      setForm((current) => ({
        ...current,
        caseAttachments: (current.caseAttachments ?? []).filter(
          (attachment) => !attachment.blobId || !staleIds.has(attachment.blobId),
        ),
      }));
      showToast('工作区、API 或登录状态已变更，请重新上传样例附件');
      return;
    }
    if (!temporaryPackageBlobs.canCommit(form.packageBlob)) {
      setForm((current) => ({ ...current, packageBlob: undefined }));
      showToast('API 配置已变更，请重新上传 Skill 包');
      return;
    }
    if (!validateStep(1) || !validateStep(2) || !validateStep(3)) {
      if (!(form.nameZh || form.name || '').trim()) setStep(1);
      else setStep(2);
      return;
    }

    const prev = !isNew ? skills.find((s) => s.id === target) : null;
    const nameZh = (form.nameZh || form.name || '').trim();
    let cmd = form.command.trim() || `/${nameZh.toLowerCase().replace(/\s+/g, '-')}`;
    if (!cmd.startsWith('/')) cmd = `/${cmd}`;

    const reasons: AssetApprovalReason[] = [];
    // 新建或尚未上架的 Skill 保存即进入发布审批，不再由提交人决定是否申请上架。
    if (!prev?.published) reasons.push('publish_executable');
    if (form.visibility === 'public' && prev?.visibility !== 'public') reasons.push('visibility_public');

    if (reasons.includes('publish_executable') || reasons.includes('update_version')) {
      const gate = assertSkillScanAllowsApproval(form.securityScan ?? prev?.securityScan);
      if (!gate.ok) {
        showToast(gate.message || '安全扫描未通过，无法发起上架审批');
        return;
      }
      if (gate.message) showToast(gate.message);
    }

    const userName = getCurrentUserName() || 'Mcyo';
    const userId = getCurrentUserId();
    const id = isNew ? `skill-${Date.now()}` : (target as string);
    const stamp = new Date().toISOString();

    const visibility: SkillVisibility = normalizeSkillVisibility(form.visibility, 'org');

    const envInfo = {
      dependencies: form.envInfo?.dependencies?.trim() || undefined,
      framework: form.envInfo?.framework?.trim() || undefined,
      runtimeVersion: form.envInfo?.runtimeVersion?.trim() || undefined,
      hardwareNetwork: form.envInfo?.hardwareNetwork?.trim() || undefined,
    };
    const hasEnv = Object.values(envInfo).some(Boolean);

    const normalizedCaseAttachments = (form.caseAttachments ?? []).length
      ? form.caseAttachments
      : undefined;
    const contentUpdatedAt = resolveSkillContentUpdatedAt(
      prev ?? undefined,
      { packageBlob: form.packageBlob, caseAttachments: normalizedCaseAttachments },
      stamp,
    );

    const draft = syncSkillZhPrimary({
      ...form,
      id,
      nameZh,
      nameEn: (form.nameEn || '').trim(),
      descZh: (form.descZh || form.desc || '').trim(),
      descEn: (form.descEn || '').trim(),
      category: 'office',
      command: cmd,
      version: form.version.trim() || '1.0.0',
      connector: '', // 1.0 不打通连接器
      tags: Array.isArray(form.tags) ? form.tags : [],
      searchKeywords: Array.isArray(form.searchKeywords) ? form.searchKeywords : [],
      instructions: form.instructions?.trim() || undefined,
      planSteps: (form.planSteps ?? []).map((s) => s.trim()).filter(Boolean),
      usageNotes: form.usageNotes?.trim() || undefined,
      cases: (form.cases ?? [])
        .map((c) => ({
          title: (c.title || '').trim(),
          input: c.input?.trim() || undefined,
          output: c.output?.trim() || undefined,
        }))
        .filter((c) => c.title),
      caseAttachments: normalizedCaseAttachments,
      packageBlob: form.packageBlob,
      envInfo: hasEnv ? envInfo : undefined,
      author: form.author?.trim() || userName,
      publisher: form.publisher?.trim() || userName,
      publisherUserId: form.publisherUserId || userId || undefined,
      invokes: prev?.invokes ?? 0,
      icon: prev?.icon ?? form.icon ?? 'fa-cube',
      iconUrl: form.iconUrl?.trim() || undefined,
      accentColor: form.accentColor || DEFAULT_SKILL_ACCENT,
      // 更改或清空分类时，一并清除旧的明细表来源说明。
      sourceLabel: prev && prev.sourceType !== form.sourceType ? undefined : form.sourceLabel,
      visibility,
      ownerDeptIds: form.ownerDeptIds ?? [],
      ownerRegionId: (form.ownerRegionId ?? null) as RegionId | null,
      // 与历史多区域字段保持同一口径；选择“不限区域”时必须清空旧值。
      ownerRegionIds: form.ownerRegionId ? (form.ownerRegionIds ?? [form.ownerRegionId]) : [],
      homepageUrl: form.homepageUrl?.trim() || undefined,
      downloadUrl: form.downloadUrl?.trim() || undefined,
      // 新建/未上架 Skill 在终审通过前不可调用；已上架 Skill 编辑时保持上架。
      published: Boolean(prev?.published),
      // 可调用/精选不参与是否提审的判断，也不直接改变 published。
      callable: Boolean(form.callable),
      // 新配置只写 Skill Hub 精选字段；featuredInDoTask 仅保留旧数据读取兼容。
      featuredInMssMarket: Boolean(form.featuredInMssMarket),
      createdAt: prev?.createdAt || form.createdAt || stamp,
      contentUpdatedAt,
      updatedAt: stamp,
      updatedBy: userName,
    });

    try {
      draft.versions = archiveSkillVersion(prev ?? undefined, draft);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '版本归档失败');
      return;
    }
    const saved = await saveSkillNow(draft, isNew, form.updatedAt);
    if (!saved.synced) {
      showToast(`保存失败：${saved.detail || '请检查后端连接'}`);
      return;
    }
    void evaluateAndPersistSkill(draft, (status, report) => {
      if (status === 'started') showToast('技能已保存，正在自动生成 TRACE 评测报告…');
      else if (status === 'completed') {
        showToast(
          `评测完成：${report?.overallScore.toFixed(1) ?? '—'}/5 · ${report?.source === 'hybrid' ? '模型 + 规则' : '规则评测'}`,
        );
      } else showToast('评测服务暂不可用，技能已保存，可稍后重试评测');
    });
    temporaryPackageBlobs.finish(form.packageBlob);
    caseAttachmentUploadsRef.current.clear();

    if (reasons.length) {
      const approval = { recordId: `apr_${id}_${stamp}`, assetId: id, assetName: skillDisplayName(draft), reasons };
      setPendingApproval(approval);
      await submitSavedApproval(approval);
    } else {
      onClose();
      showToast('技能已保存，保持已发布状态' + shareSyncSaveHint());
    }
  };

  const handleSave = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      if (pendingApproval) await submitSavedApproval(pendingApproval);
      else await saveDraft();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const stepHint =
    step === 0
      ? '优先上传标准 Skill 包，自动解析后再配置范围'
      : step === 1
        ? '中英文名称与描述；默认界面展示中文'
      : step === 2
          ? '默认部门可见；设置全部门可见需审批'
          : form.published
            ? '已发布 Skill 保存编辑后保持发布状态'
            : '保存即提交发布审批，终审通过后前台展示';

  return (
    <CenterModal
      open
      elevate
      size="2xl"
      title={isNew ? '提报 Skill' : '编辑 Skill'}
      onClose={handleClose}
      actions={
        <div className="flex w-full items-center justify-between gap-2">
          <p className="hidden text-[11px] text-zinc-500 sm:block">{stepHint}</p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              disabled={saving}
              className="rounded-xl border border-zinc-200 px-3 py-1.5 text-[13px] text-zinc-600 hover:bg-zinc-50"
            >
              取消
            </button>
            {step > (isNew ? 0 : 1) ? (
              <button
                type="button"
                onClick={() => setStep((step - 1) as WizardStep)}
                disabled={saving || !!pendingApproval}
                className="rounded-xl border border-zinc-200 px-3 py-1.5 text-[13px] text-zinc-700 hover:bg-zinc-50"
              >
                上一步
              </button>
            ) : null}
            {step < 3 ? (
              <button
                type="button"
                onClick={() => {
                  if (step === 0) {
                    showToast('请上传 Skill 包，或选择「空白创建」');
                    return;
                  }
                  goNext();
                }}
                className="rounded-xl bg-zinc-900 px-3 py-1.5 text-[13px] font-medium text-white hover:bg-zinc-800"
              >
                下一步
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="rounded-xl bg-claw-600 px-3 py-1.5 text-[13px] font-medium text-white hover:bg-claw-700"
              >
                {saving ? '正在保存…' : pendingApproval ? '重试审批' : form.published ? '保存' : '提交审批'}
              </button>
            )}
          </div>
        </div>
      }
    >
      <fieldset disabled={saving || !!pendingApproval} className="min-w-0 space-y-4 p-4 text-left sm:p-6">
        {approvalError && <p role="alert" className="text-sm text-red-700">{approvalError}</p>}
        {/* step tabs */}
        <div className="flex flex-wrap gap-1.5">
          {STEPS.filter((s) => (isNew ? true : s.id !== 0)).map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                if (!isNew && s.id === 0) return;
                if (isNew && s.id > 0 && s.id > step + 1) return;
                setStep(s.id);
              }}
              className={cn(
                'rounded-full px-2.5 py-1 text-[11px] font-semibold',
                step === s.id
                  ? 'bg-claw-600 text-white'
                  : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200',
              )}
            >
              {s.label}
            </button>
          ))}
        </div>

        {step === 0 && isNew ? (
          <div className="space-y-3">
            <div className="rounded-2xl border border-dashed border-zinc-300 bg-zinc-50/80 px-4 py-8 text-center">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-white shadow-sm">
                <i className="fa-solid fa-file-zipper text-[18px] text-claw-600" />
              </div>
              <p className="text-[15px] font-semibold text-zinc-900">一键上传 Skill 包</p>
              <p className="mx-auto mt-1 max-w-md text-[12px] leading-relaxed text-zinc-500">
                支持业界常见 <code className="text-zinc-700">.skill.zip</code> /
                <code className="text-zinc-700"> .rar</code> /
                <code className="text-zinc-700"> SKILL.md</code> / 清单 JSON。
                自动解析名称、描述与正文，保存后生成 TRACE 五维评测报告。
              </p>
              <input
                ref={fileRef}
                type="file"
                accept={`.zip,.skill.zip,.md,.skill.md,.json,${RAR_PACKAGE_ACCEPT},application/zip`}
                className="hidden"
                onChange={(e) => void handleUpload(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                disabled={parsing}
                onClick={() => fileRef.current?.click()}
                className="mt-4 rounded-xl bg-claw-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-claw-700 disabled:opacity-60"
              >
                {parsing ? '解析中…' : '选择文件并解析'}
              </button>
              {packName ? (
                <p className="mt-2 text-[11px] text-emerald-700">已载入：{packName}</p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => {
                temporaryPackageBlobs.discard(form.packageBlob);
                setForm(emptySkill());
                setPackName(null);
                setStep(1);
              }}
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-[13px] font-medium text-zinc-700 hover:bg-zinc-50"
            >
              不使用包 · 空白创建
            </button>
          </div>
        ) : null}

        {step === 1 ? (
          <div className="space-y-3">
            {packName ? (
              <p className="rounded-lg bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800">
                来自包解析：{packName} · 可继续改写字段
              </p>
            ) : null}
            <FormField
              label="自定义头像"
              hint="上传 PNG/JPG/WebP（≤512KB）。以 data URL 保存，GitHub Pages 静态站也可预览。"
            >
              <div className="flex items-center gap-3">
                <SkillAvatar
                  skillId={form.id || 'new'}
                  icon={form.icon || 'fa-cube'}
                  iconUrl={form.iconUrl}
                  size={48}
                  title={form.nameZh || form.name || 'Skill'}
                />
                <div className="min-w-0 flex-1 space-y-2">
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="block w-full text-[12px] text-zinc-600 file:mr-2 file:rounded-lg file:border-0 file:bg-zinc-900 file:px-3 file:py-1.5 file:text-[11px] file:font-semibold file:text-white"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      void readSkillIconFile(file)
                        .then((dataUrl) => {
                          setForm({ ...form, iconUrl: dataUrl });
                          useMarketplaceStore.getState().showToast('自定义头像已上传');
                        })
                        .catch((err: Error) =>
                          useMarketplaceStore.getState().showToast(err.message || '上传失败'),
                        );
                    }}
                  />
                  {form.iconUrl ? (
                    <button
                      type="button"
                      className="text-[11px] font-medium text-zinc-500 hover:text-zinc-800"
                      onClick={() => setForm({ ...form, iconUrl: undefined })}
                    >
                      清除上传，改用默认图标
                    </button>
                  ) : null}
                </div>
              </div>
            </FormField>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <FormField label="中文名称（默认展示）">
                <FormInput
                  value={form.nameZh || ''}
                  onChange={(e) => setForm({ ...form, nameZh: e.target.value, name: e.target.value })}
                  placeholder="例如：电渠评论分析"
                />
              </FormField>
              <FormField label="English name">
                <FormInput
                  value={form.nameEn || ''}
                  onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
                  placeholder="e.g. Ecommerce Review Analysis"
                />
              </FormField>
            </div>
            <SkillExecutionModeField value={form.executionMode} onChange={(executionMode) => setForm({ ...form, executionMode })} />
            <SkillSourceField
              value={form.sourceType}
              onChange={(sourceType) => setForm({ ...form, sourceType })}
            />
            <FormField label="中文描述（默认展示）">
              <FormTextarea
                rows={2}
                value={form.descZh || ''}
                onChange={(e) => setForm({ ...form, descZh: e.target.value, desc: e.target.value })}
              />
            </FormField>
            <FormField label="English description">
              <FormTextarea
                rows={2}
                value={form.descEn || ''}
                onChange={(e) => setForm({ ...form, descEn: e.target.value })}
              />
            </FormField>
            <div className="grid grid-cols-2 gap-2">
              <FormField label="调用指令">
                <FormInput
                  placeholder="/my-skill"
                  value={form.command}
                  onChange={(e) => setForm({ ...form, command: e.target.value })}
                />
              </FormField>
              <FormField label="版本号">
                <FormInput
                  value={form.version}
                  onChange={(e) => setForm({ ...form, version: e.target.value })}
                />
              </FormField>
            </div>
            <FormField label="下载链接" hint="填写后，详情页下载会跳转到此链接；留空则下载 Skill 包。">
              <FormInput
                type="url"
                maxLength={2048}
                value={form.downloadUrl ?? ''}
                onChange={(e) => setForm({ ...form, downloadUrl: e.target.value })}
                placeholder="https://…"
              />
            </FormField>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <FormField label="创建人">
                <FormInput
                  value={form.author ?? ''}
                  onChange={(e) => setForm({ ...form, author: e.target.value })}
                  placeholder={getCurrentUserName() || '当前用户'}
                />
              </FormField>
              <FormField label="发布方">
                <FormInput
                  value={form.publisher ?? ''}
                  onChange={(e) => setForm({ ...form, publisher: e.target.value })}
                  placeholder={getCurrentUserName() || '当前用户'}
                />
              </FormField>
            </div>
            <FormField
              label="Skill 正文（对话执行时注入）"
              hint="标准化包中的 SKILL.md 正文会填到这里"
            >
              <FormTextarea
                rows={7}
                className="font-mono text-[12px] leading-relaxed"
                placeholder={'你是某某 Skill（/指令）。\n\n## 能力范围\n...\n\n## 必须输出\n...'}
                value={form.instructions ?? ''}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
              />
            </FormField>
              <FormField
                label="Skill 压缩包"
                hint="上传 .zip 或 .rar（RAR 会自动转为 ZIP）；重新上传请同时填写新版本号，保存后可在详情页「版本」下载历史包"
              >
                <div className="space-y-2">
                  <input
                    type="file"
                    accept={`.zip,${RAR_PACKAGE_ACCEPT},application/zip`}
                    disabled={uploadingPackage}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      if (!file.name.toLowerCase().endsWith('.zip') && !isRarPackageName(file.name)) {
                        showToast('请上传 .zip 或 .rar 格式的 Skill 包');
                        return;
                      }
                      const uploadGeneration = temporaryPackageBlobs.currentGeneration();
                      // RAR 转换期间同样显示「上传中」并禁用选择框
                      setUploadingPackage(true);
                      let upload: File;
                      try {
                        upload = await normalizePackageUploadFile(file, {
                          maxCompressedBytes: null,
                          maxEntries: null,
                          maxFiles: null,
                        });
                      } catch (error) {
                        if (temporaryPackageBlobs.isCurrent(uploadGeneration)) {
                          setUploadingPackage(false);
                          showToast(packageZipErrorMessage(error, 'RAR 转换失败，请改用 ZIP 上传'));
                        }
                        return;
                      }
                      if (!temporaryPackageBlobs.isCurrent(uploadGeneration)) return;
                      const ok = await storePackageBlob(upload, uploadGeneration);
                      if (!temporaryPackageBlobs.isCurrent(uploadGeneration)) return;
                      showToast(
                        ok
                          ? `已上传 Skill 包：${upload.name}`
                          : 'Skill 包上传失败，请检查后端连接后重试',
                      );
                    }}
                    className="block w-full text-[12px] file:mr-3 file:rounded-lg file:border-0 file:bg-zinc-900 file:px-3 file:py-1.5 file:text-[12px] file:font-medium file:text-white"
                  />
                  {uploadingPackage ? (
                    <p className="text-[11px] text-zinc-500">
                      <i className="fa-solid fa-spinner fa-spin mr-1" />
                      上传中…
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
                        onClick={removePackageBlob}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 transition hover:bg-rose-50 hover:text-rose-600"
                      >
                        移除
                      </button>
                    </div>
                  ) : null}
                </div>
              </FormField>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="text-[12px] font-medium text-zinc-500 hover:text-zinc-800"
            >
              {showAdvanced ? '收起高级项' : '展开高级项（计划 / 须知 / 案例 / 环境）'}
            </button>
            {showAdvanced ? (
              <>
              <FormField label="执行计划步骤（每行一步）" hint="1.0 可选">
                <FormTextarea
                  rows={4}
                  className="font-mono text-[12px] leading-relaxed"
                  value={(form.planSteps ?? []).join('\n')}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      planSteps: e.target.value
                        .split('\n')
                        .map((s) => s.trimEnd())
                        .filter((s) => s.trim().length > 0),
                    })
                  }
                />
              </FormField>
              <FormField
                label="使用须知"
                hint="前置条件、权限要求、注意事项与限制规则（详情「使用须知」Tab）"
              >
                <FormTextarea
                  rows={4}
                  value={form.usageNotes ?? ''}
                  onChange={(e) => setForm({ ...form, usageNotes: e.target.value })}
                  placeholder={'1. 前置条件…\n2. 权限要求…\n3. 注意事项…'}
                />
              </FormField>
              <FormField
                label="案例（每行一条：标题|输入|输出）"
                hint="详情「案例」Tab；竖线分隔，可只填标题"
              >
                <FormTextarea
                  rows={3}
                  className="font-mono text-[12px]"
                  value={(form.cases ?? [])
                    .map((c) => [c.title, c.input || '', c.output || ''].join('|'))
                    .join('\n')}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      cases: e.target.value
                        .split('\n')
                        .map((line) => line.trim())
                        .filter(Boolean)
                        .map((line) => {
                          const [title, input, output] = line.split('|').map((s) => s.trim());
                          return { title: title || line, input, output };
                        }),
                    })
                  }
                  placeholder="周报生成|输入本周要点…|输出结构化周报…"
                />
              </FormField>
              <FormField
                label="使用案例附件"
                hint="支持 PDF / PPTX；详情「概览 · 使用案例」可在线预览"
              >
                <div className="space-y-2">
                  <input
                    type="file"
                    accept=".pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation"
                    disabled={uploadingCase}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      const lower = file.name.toLowerCase();
                      if (!lower.endsWith('.pdf') && !lower.endsWith('.pptx')) {
                        showToast('仅支持 PDF / PPTX 附件');
                        return;
                      }
                      if (file.size > CASE_ATTACHMENT_MAX_BYTES) {
                        showToast('样例附件请控制在 100MB 以内');
                        return;
                      }
                      const generation = caseUploadGenerationRef.current;
                      const isPdf = lower.endsWith('.pdf');
                      const mimeType = isPdf ? PDF_MIME_TYPE : PPTX_MIME_TYPE;
                      setUploadingCase(true);
                      try {
                        const dataUrl = await new Promise<string>((resolve, reject) => {
                          const reader = new FileReader();
                          reader.onload = () => resolve(String(reader.result ?? ''));
                          reader.onerror = () => reject(reader.error ?? new Error('file_read_failed'));
                          reader.readAsDataURL(file);
                        });
                        const uploaded = await uploadWorkspaceBlob({
                          name: file.name,
                          mimeType,
                          dataUrl,
                        });
                        if (
                          generation !== caseUploadGenerationRef.current ||
                          !isWorkspaceBlobUploadContextCurrent(uploaded)
                        ) {
                          void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
                          return;
                        }
                        caseAttachmentUploadsRef.current.set(uploaded.id, uploaded);
                        const item: PortalCasePreviewFile = {
                          name: uploaded.name,
                          mimeType,
                          size: uploaded.size,
                          url: uploaded.url,
                          blobId: uploaded.id,
                          kind: isPdf ? 'pdf' : 'pptx',
                        };
                        setForm((f) => ({
                          ...f,
                          caseAttachments: [...(f.caseAttachments ?? []), item],
                        }));
                        showToast(`已上传附件：${uploaded.name}`);
                      } catch {
                        if (generation === caseUploadGenerationRef.current) {
                          showToast('附件上传失败，请检查后端连接后重试');
                        }
                      } finally {
                        if (generation === caseUploadGenerationRef.current) {
                          setUploadingCase(false);
                        }
                      }
                    }}
                    className="block w-full text-[12px] file:mr-3 file:rounded-lg file:border-0 file:bg-zinc-900 file:px-3 file:py-1.5 file:text-[12px] file:font-medium file:text-white"
                  />
                  {uploadingCase ? (
                    <p className="text-[11px] text-zinc-500">
                      <i className="fa-solid fa-spinner fa-spin mr-1" />
                      上传中…
                    </p>
                  ) : null}
                  {(form.caseAttachments ?? []).map((att, idx) => (
                    <div
                      key={`${att.blobId ?? att.name}-${idx}`}
                      className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50/80 px-2.5 py-1.5"
                    >
                      <i
                        className={cn(
                          'text-[12px]',
                          att.kind === 'pdf'
                            ? 'fa-solid fa-file-pdf text-rose-500'
                            : 'fa-solid fa-file-powerpoint text-orange-500',
                        )}
                      />
                      <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-700">{att.name}</span>
                      <button
                        type="button"
                        onClick={() => {
                          if (att.blobId) {
                            const uploaded = caseAttachmentUploadsRef.current.get(att.blobId);
                            caseAttachmentUploadsRef.current.delete(att.blobId);
                            if (uploaded) {
                              void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
                            }
                          }
                          setForm((f) => ({
                            ...f,
                            caseAttachments: (f.caseAttachments ?? []).filter((_, i) => i !== idx),
                          }));
                        }}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 transition hover:bg-rose-50 hover:text-rose-600"
                      >
                        移除
                      </button>
                    </div>
                  ))}
                </div>
              </FormField>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <FormField label="环境依赖">
                  <FormInput
                    value={form.envInfo?.dependencies ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        envInfo: { ...form.envInfo, dependencies: e.target.value },
                      })
                    }
                    placeholder="Node / Python / 浏览器…"
                  />
                </FormField>
                <FormField label="算法框架">
                  <FormInput
                    value={form.envInfo?.framework ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        envInfo: { ...form.envInfo, framework: e.target.value },
                      })
                    }
                    placeholder="LLM / RAG / 规则引擎…"
                  />
                </FormField>
                <FormField label="运行版本">
                  <FormInput
                    value={form.envInfo?.runtimeVersion ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        envInfo: { ...form.envInfo, runtimeVersion: e.target.value },
                      })
                    }
                    placeholder="平台运行时 / 模型版本"
                  />
                </FormField>
                <FormField label="硬件 / 网络">
                  <FormInput
                    value={form.envInfo?.hardwareNetwork ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        envInfo: { ...form.envInfo, hardwareNetwork: e.target.value },
                      })
                    }
                    placeholder="内网 / GPU / 带宽要求"
                  />
                </FormField>
              </div>
              </>
            ) : null}
            <p className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-[11px] text-zinc-500">
              1.0 不配置连接器：Skill 以正文与指令沉淀为主，连接器打通列入后续版本。使用须知 / 案例 / 环境请展开高级项填写。
            </p>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="space-y-3">
            <FormField
              label="业务场景分类"
              hint="与业务用户 MSS 集市视角对齐；用于场景技能筛选与归类"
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
                {listVisibleBusinessScenarioCategories().map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </FormSelect>
            </FormField>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <FormField
                label="应用领域（单选）"
                hint={
                  isPlatformOps
                    ? '每个技能只挂一个领域，避免 MSS 场景技能列表出现多职能误会'
                    : '能力开发仅可归属本人组织职能（单选）'
                }
              >
                <FormSelect
                  value={(form.ownerDeptIds ?? [])[0] ?? ''}
                  onChange={(e) => {
                    const v = e.target.value as DeptId | '';
                    setForm({ ...form, ownerDeptIds: v ? [v] : [] });
                  }}
                >
                  <option value="">选择应用领域</option>
                  {HQ_DEPTS.filter((d) => selectableDepts.includes(d.id)).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </FormSelect>
              </FormField>
              <FormField
                label="应用区域"
                hint={
                  isPlatformOps
                    ? '不选表示适用于全部区域；也可指定单一区域'
                    : '不选表示适用于全部区域；指定时仅可选本人组织区域'
                }
              >
                <FormSelect
                  value={form.ownerRegionId ?? ''}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      ownerRegionId: (e.target.value || null) as RegionId | null,
                      ownerRegionIds: e.target.value ? [e.target.value] : [],
                    })
                  }
                >
                  <option value="">— 不限区域 —</option>
                  {REGIONS.filter((r) => selectableRegions.includes(r.id)).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </FormSelect>
              </FormField>
            </div>

            <FormField label="运营标签（逗号分隔）">
              <FormInput
                value={(form.tags ?? []).join(', ')}
                onChange={(e) =>
                  setForm({
                    ...form,
                    tags: e.target.value
                      .split(',')
                      .map((t) => t.trim())
                      .filter(Boolean),
                  })
                }
              />
            </FormField>

            <SkillHubTagEditor
              tags={form.hubTags}
              showSecondary={showSecondaryTags}
              onToggle={toggleHubTag}
              recognizing={recognizingTags}
              onRecognize={refreshKeywords}
              onShowSecondary={() => setShowSecondaryTags(true)}
            />

            <div className="rounded-xl border border-zinc-200 px-3 py-2.5 space-y-2">
              <p className="text-[13px] font-semibold text-zinc-800">发布权限范围</p>
              <p className="text-[11px] text-zinc-500">
                部门可见：仅归属职能与登录用户部门匹配时可见；发布方与平台运营可管理全部。
                全部门可见：不区分登录用户所属部门，需通过审批。
              </p>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="skill-vis"
                  className="accent-claw-600"
                  checked={normalizeSkillVisibility(form.visibility, 'org') === 'org'}
                  onChange={() => setForm({ ...form, visibility: 'org' })}
                />
                <span className="text-[13px] font-medium text-zinc-800">
                  {SKILL_VISIBILITY_LABELS.org}
                </span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="skill-vis"
                  className="accent-claw-600"
                  checked={normalizeSkillVisibility(form.visibility, 'org') === 'public'}
                  onChange={() => setForm({ ...form, visibility: 'public' })}
                />
                <span className="text-[13px] font-medium text-zinc-800">
                  {SKILL_VISIBILITY_LABELS.public}
                </span>
              </label>
            </div>
          </div>
        ) : null}

        {step === 3 ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-zinc-200 px-3 py-2.5 space-y-2">
              <p className="text-[13px] font-semibold text-zinc-800">发布与调用状态</p>
              <p className="text-[11px] text-zinc-500">
                {form.published
                  ? '该 Skill 已发布。保存本次编辑后继续保持前台展示；如申请全部门可见，仍需完成对应审批。'
                  : '保存后自动发起发布审批。终审通过前 Skill 保持未发布，不可被对话或任务调用。'}
              </p>
              <p className="rounded-lg bg-zinc-50 px-3 py-2 text-[11px] leading-snug text-zinc-600">
                发布审批只控制前台展示；「上架可调用」控制发布后的在线调用，「精选」仅控制
                AI工具Hub → Skill Hub 的「精选推荐」。
              </p>
            </div>

            <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/80 px-3 py-2.5 space-y-3">
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-claw-600"
                  checked={Boolean(form.callable)}
                  onChange={(e) => setForm({ ...form, callable: e.target.checked })}
                />
                <span>
                  <span className="block text-[13px] font-medium text-zinc-800">上架可调用</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-zinc-500">
                    勾选后，终审发布的 Skill 可在线调用；未勾选仍可在前台浏览和下载。
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-claw-600"
                  checked={Boolean(form.featuredInMssMarket)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      featuredInMssMarket: e.target.checked,
                    })
                  }
                />
                <span>
                  <span className="block text-[13px] font-medium text-zinc-800">精选</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-zinc-500">
                    仅控制 AI工具Hub → Skill Hub 的「精选推荐」分组；不影响发布审批、普通列表展示和在线调用。
                  </span>
                </span>
              </label>
            </div>

            <div className="rounded-xl bg-zinc-900 px-3 py-2.5 text-[12px] leading-relaxed text-zinc-200">
              <p className="font-semibold text-white">{form.published ? '保存后' : '提交后'}</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                <li>资产写入：Skill 沉淀</li>
                <li>
                  权限范围：
                  {getSkillVisibilityLabel(form.visibility)}
                </li>
                {form.published ? (
                  <li>发布状态：保持已上架</li>
                ) : (
                  <li>触发审批：终审通过后正式上架</li>
                )}
                <li>
                  发布配置：上架可调用{form.callable ? '已选' : '未选'}、Skill Hub 精选
                  {form.featuredInMssMarket ? '已选' : '未选'}
                </li>
              </ul>
            </div>
          </div>
        ) : null}
      </fieldset>
    </CenterModal>
  );
}

export type { EditorTarget as SkillEditorTarget };
