/**
 * [INPUT]: 平台资产及组织归属的类型定义。
 * [OUTPUT]: Skill、Agent、Tool 等业务类型。
 * [POS]: 前端目录数据契约。Skill 分别保存版本归档与下载展示设置，执行包引用可携带材料标签。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
/** 与根目录 index.html 设计稿对齐的原始种子类型（单一数据源） */

import type { AgentMaterialTags } from '@/domain/agentMaterialTags';
import type { AgentCapabilityTypeId } from '@/domain/agentHubFilters';
import type { AgentLifecycleStatus } from '@/domain/agentLifecycle';
import type { BusinessScenarioId } from '@/domain/businessScenarios';
import type { SkillHubTags } from '@/domain/skillHubTags';
import type { ToolDeliveryForm } from '@/domain/externalToolDelivery';
import type { PortalCasePreviewFile } from '@/domain/prototype/portalContent';
import type {
  ExternalToolTypeId,
  ToolRegion,
} from '@/domain/externalToolTaxonomy';
import type {
  AssetSourceType,
  AssetVisibility,
  DeptId,
  RegionId,
} from '@/domain/orgTaxonomy';

export type EfficiencyCategory = 'office' | 'manage' | 'process' | 'experience';

/** @deprecated 请优先使用 DeptId（domain/orgTaxonomy）；保持兼容首页既有命名 */
export type HomeCategory = DeptId;

/**
 * 上传的资源包（Skill 文件包 / Agent 执行包）：只存 blob 引用，
 * 不把解压内容塞进 CenterRecord 那条 JSON——包内可能有几十个文件，展开会撑爆它。
 * 详情页按需拉取并在浏览器内解压成文件树，原始 zip 供「下载原包」直接复用。
 */
export interface UploadedPackageRef extends AgentMaterialTags {
  id: string;
  url: string;
  name: string;
  size: number;
  uploadedAt: string;
}

export type SkillEvaluationMetric = { score: number; reason: string };
export type SkillEvaluationDimension = {
  score: number;
  reason: string;
  items: Record<string, SkillEvaluationMetric>;
};
export type SkillEvaluationReport = {
  status: 'completed' | 'rules_only';
  source: 'hybrid' | 'rules';
  evaluatedAt: string;
  overallScore: number;
  grade: string;
  summary: string;
  dimensions: {
    trust: SkillEvaluationDimension;
    reliability: SkillEvaluationDimension;
    adaptability: SkillEvaluationDimension;
    convention: SkillEvaluationDimension;
    effectiveness: SkillEvaluationDimension;
  };
  warnings: string[];
};

export interface AgentInputOutputInfo {
  /** §4.2 三段式中间环节：用业务语言说明 Agent 会做哪些处理（识别/抽取/匹配/生成…） */
  processSteps?: string[];
  inputTypes?: string[];
  inputFormat?: string;
  inputFields?: string[];
  inputExample?: string;
  supportedFiles?: string[];
  outputFormat?: string;
  outputFields?: string[];
  outputExample?: string;
  resultUsage?: string;
}

export interface AgentQuickStartInfo {
  prerequisites?: string[];
  inputRequirements?: string[];
  steps?: string[];
  installGuide?: string;
  faqs?: Array<{ question: string; answer: string }>;
}

export interface AgentCaseItem {
  title: string;
  scenario?: string;
  audience?: string;
  problem?: string;
  input?: string;
  output?: string;
  outcome?: string;
  resourceUrl?: string;
}

export interface AgentEnvironmentInfo {
  /** 后台自由填写的适配业务流程。 */
  adaptationProcess?: string;
  platforms?: string[];
  usageModes?: string[];
  requirements?: string[];
  configuration?: string[];
  packageGuide?: string;
  requiresCode?: boolean;
  supportsAssistantImport?: boolean;
}

/** Skill / Tool 共用的归属与上架字段 */
export interface AssetOwnershipFields {
  ownerDeptIds?: DeptId[];
  ownerRegionId?: RegionId | null;
  /** 多区域（历史字段）；与 ownerRegionId 并存时以非空数组为准 */
  ownerRegionIds?: RegionId[];
  publisher?: string;
  publisherUserId?: string;
  sourceType?: AssetSourceType;
  visibility?: AssetVisibility;
  homepageUrl?: string;
  scenarioTags?: string[];
}

export interface PrototypeAgentSeed {
  id: string;
  name: string;
  desc: string;
  category: EfficiencyCategory;
  bizLine: string;
  homeTag: HomeCategory;
  author: string;
  /** 能力上架：通过审批后可供调用（目录可见） */
  published: boolean;
  /**
   * 精选露出：出现在业务「做任务 · 场景专家」。
   * 未设置时回退短名单（营销/知识门面专家）。
   */
  featuredInDoTask?: boolean;
  invokes: number;
  skillIds: string[];
  chatId: string;
  icon: string;
  color: string;
  /**
   * 数字员工形象：系统预设头像 id（见 agentAvatars）
   * 与 avatarUrl 二选一优先；有自定义上传时以 avatarUrl 为准
   */
  avatarPresetId?: string;
  /** 自定义上传头像（data URL 或 https） */
  avatarUrl?: string;
  systemPrompt?: string;
  /** 调用时优先挂载的主 Skill */
  primarySkillId?: string;
  /** 专家中心「调用」演示任务（可覆盖 pack） */
  demoPrompt?: string;
  /** 多 Skill 编排计划步骤 */
  planSteps?: string[];
  /** §6.1 一句话价值：用业务语言说明能帮用户完成什么工作，用于详情标题区 */
  valueProposition?: string;
  /** 前台详情页核心能力、适用对象与边界 */
  capabilities?: string[];
  targetUsers?: string[];
  capabilityBoundaries?: string[];
  /** §6.4 适用判断：适合 / 不适合 / 是否需人工复核 */
  suitableFor?: string[];
  notSuitableFor?: string[];
  requiresHumanReview?: boolean;
  /** 详情页结构化输入输出、快速上手与案例 */
  inputOutput?: AgentInputOutputInfo;
  quickStart?: AgentQuickStartInfo;
  cases?: AgentCaseItem[];
  /** 案例样例附件，与 Skill Hub 口径一致；当前支持 PDF / PPTX 在线预览。 */
  caseAttachments?: PortalCasePreviewFile[];
  /** 版本与维护信息 */
  version?: string;
  versionSummary?: string;
  createdAt?: string;
  updatedAt?: string;
  maintainer?: string;
  /**
   * 成熟度状态（可运行 / 建设中）：决定详情页的使用入口与操作指引。
   * 与运行时的 canRun 是两个维度，缺省按「已上架且挂了 Skill」推断，
   * 见 domain/agentLifecycle。
   */
  lifecycleStatus?: AgentLifecycleStatus;
  /** 建设中 Agent 的 Demo 入口；有则主按钮为「查看 Demo」 */
  demoUrl?: string;
  /** 解决方案文档（PPT / Word）入口；无 Demo 时主按钮降级到它 */
  solutionDocUrl?: string;
  /**
   * 上传的 Agent 执行包：「文件」展示原包目录树，
   * 且「下载执行包」下发真实原包，而不是前端即时生成的资源包。
   */
  packageBlob?: UploadedPackageRef;
  /** 环境、安装与反馈入口 */
  environment?: AgentEnvironmentInfo;
  installCommand?: string;
  feedbackUrl?: string;
  /** 归属机关职能（可多选；缺省回退 homeTag） */
  ownerDeptIds?: DeptId[];
  /** 相关一线区域（用于区域轴筛选） */
  ownerRegionIds?: RegionId[];
  publisher?: string;
  publisherUserId?: string;
  sourceType?: AssetSourceType;
  visibility?: AssetVisibility;
  /** 场景地图聚合标签（与 Tool/门户 content 对齐） */
  scenarioTags?: string[];
  /** 业务场景分类（与业务用户 MSS 集市视角对齐；缺省回退技能/静态映射） */
  businessScenarioId?: BusinessScenarioId;
  /**
   * Agent Hub 详情展示的能力类型。
   * 缺省时按名称 / 简介 / 场景标签关键词推断，见 domain/agentHubFilters。
   */
  capabilityTypeIds?: AgentCapabilityTypeId[];
}

export type SkillExecutionMode = 'prompt' | 'script' | 'agent';

export interface PrototypeSkillSeed extends AssetOwnershipFields {
  /** 明细表填写的具体来源，保留平台名称等原文。 */
  sourceLabel?: string;
  /** 配置后详情页下载优先跳转此地址；留空使用 Skill 包。 */
  downloadUrl?: string;
  executionMode?: SkillExecutionMode;
  id: string;
  /**
   * 主展示名（兼容旧数据）——写入时与 nameZh 同步；列表默认展示中文。
   */
  name: string;
  desc: string;
  /** 中文名称（默认展示） */
  nameZh?: string;
  /** 英文名称 */
  nameEn?: string;
  /** 中文描述（默认展示） */
  descZh?: string;
  /** 英文描述 */
  descEn?: string;
  category: EfficiencyCategory;
  command: string;
  author: string;
  version: string;
  connector: string;
  /**
   * 发布状态：终审通过后进入前台展示；新建/未发布 Skill 保存时固定提审。
   */
  published: boolean;
  /**
   * 「上架可调用」独立运行开关：发布后是否允许在线调用。
   * 与 published/发布审批相互独立，未开启时仍可前台展示、浏览和下载。
   * 旧数据未设置时，编辑界面按 published 兼容回填。
   */
  callable?: boolean;
  /**
   * 历史精选字段；旧数据读取时作为 featuredInMssMarket 的回退。
   * 未设置时回退静态 HOME_BUSINESS_SKILLS 白名单。
   * @deprecated 语义等同 featuredInMssMarket；保留字段兼容旧数据
   */
  featuredInDoTask?: boolean;
  /**
   * 是否进入「AI工具Hub → Skill Hub → 精选推荐」（优先于旧字段）。
   * 不参与发布、普通列表展示、在线调用或其它入口的可见性判定。
   */
  featuredInMssMarket?: boolean;
  /** Skill Hub 所属业务场景（缺省回退静态映射表） */
  businessScenarioId?: BusinessScenarioId;
  invokes: number;
  icon: string;
  /** 自定义头像（data URL 或站点相对路径）；GitHub Pages 下相对路径需带仓库前缀 */
  iconUrl?: string;
  /** 列表左边线统一黑色；不再使用多色标识 */
  accentColor?: string;
  /** 业务/运营手打标签 */
  tags: string[];
  /** SkillHub V5 受控标签。检索词由其中的细词条生成。 */
  hubTags?: SkillHubTags;
  /** 由 hubTags 细词条同步，供列表检索；不再自由抽词 */
  searchKeywords?: string[];
  /** 平台对话执行时注入的 Skill 正文（可 run） */
  instructions?: string;
  /** 挂载该 Skill 时的默认执行计划步骤 */
  planSteps?: string[];
  /** 使用须知（前置条件 / 权限 / 注意 / 限制，运营录入） */
  usageNotes?: string;
  /** 使用案例（标题、输入、输出，运营录入） */
  cases?: SkillCaseItem[];
  /**
   * 使用案例附件（详情「概览 · 使用案例」可在线预览）。
   * 仅支持 PDF / PPTX：blob 上传走 JSON base64，受 JSON_BODY_LIMIT 限制，
   * 视频类体积普遍超限，暂不开放。
   */
  caseAttachments?: PortalCasePreviewFile[];
  /** 上传的 Skill 文件包，见 UploadedPackageRef */
  packageBlob?: UploadedPackageRef;
  /** 环境与适配信息 */
  envInfo?: SkillEnvInfo;
  /** 版本清单（完整产品；当前版本仍以 version 字段为准） */
  versions?: SkillVersionRecord[];
  /** 详情「版本」页中具有自定义链接或隐藏按钮的版本。 */
  versionDownloads?: SkillVersionDownloadSetting[];
  /** 安全扫描结果（对接 IT 后写入；缺省视为未上线） */
  securityScan?: {
    status: 'not_connected' | 'pending' | 'passed' | 'failed';
    reportNote?: string;
    scannedAt?: string;
  };
  /** 上传后自动生成的 TRACE 五维评测报告。 */
  traceEvaluation?: SkillEvaluationReport;
  /** 审计时间戳（ISO 日期或 YYYY-MM-DD） */
  createdAt?: string;
  /** 技能包或案例附件最近一次更新的时间（ISO），用于 Skill 卡片 NEW 标签判断。 */
  contentUpdatedAt?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface SkillVersionDownloadSetting {
  version: string;
  hidden?: boolean;
  url?: string;
}

/** Skill 历史版本行 */
export interface SkillVersionRecord {
  executionMode?: SkillExecutionMode;
  version: string;
  notes?: string;
  publishedAt?: string;
  status?: 'active' | 'retired';
  /**
   * 该版本对应的 Skill 包。新版本上架时，上一版的包会归档到它自己那一行，
   * 这样历史版本才能各自下载到当时的 zip，而不是都指向当前包。
   */
  packageBlob?: UploadedPackageRef;
}

/** Skill 案例条目 */
export interface SkillCaseItem {
  title: string;
  input?: string;
  output?: string;
}

/** Skill 环境适配 */
export interface SkillEnvInfo {
  dependencies?: string;
  framework?: string;
  runtimeVersion?: string;
  hardwareNetwork?: string;
}

/**
 * 门户 Tool 资产（含内部连接器元数据 + 外部深链工具）
 * 外部工具：sourceType=external + homepageUrl
 */
export interface PrototypeToolSeed extends AssetOwnershipFields {
  id: string;
  name: string;
  desc: string;
  /** 展示用分类标签 */
  category: 'connector' | 'external' | 'platform';
  author: string;
  /** 能力上架：进入工具目录 / 可被技能挂载 */
  published: boolean;
  /**
   * 旧版工具精选兼容字段；当前外部工具精选只读取 external-tool-layout。
   * 新的运营配置不应再依赖此字段。
   */
  featuredInFindCases?: boolean;
  /** 货架业务场景筛选；缺省回退 toolBusinessScenarios 静态映射 */
  businessScenarioIds?: BusinessScenarioId[];
  /**
   * 上架到哪一业务货架。
   * - external → 外部工具精选
   * - internal → 内部办公推荐
   * - none → 仅配置目录
   * 缺省按 sourceType + 标签（ai-saas / hw-internal）推断。
   */
  marketShelf?: 'external' | 'internal' | 'none';
  /**
   * 外精选卡主标题（应用场景名）。缺省按 AI 能力分类 + 业务场景推断。
   */
  marketTitle?: string;
  invokes: number;
  icon: string;
  /** 外精选 / 公司工具 Logo（可上传；缺省可由官网 URL 初始化 favicon） */
  logoUrl?: string;
  tags: string[];
  /** 内部连接器类型提示 */
  connectorType?: string;
  /** 外部目录：海外 / 国内 */
  region?: ToolRegion;
  /** 外部目录：工具类型（Demo 对齐） */
  toolTypeId?: ExternalToolTypeId | string;
  /** 外部目录：同一产品可属于多个工具类型。 */
  toolTypeIds?: Array<ExternalToolTypeId | string>;
  /** 工具类型展示名（与 Excel 清单一致）。 */
  toolTypeLabels?: string[];
  /** 各工具类型内的 Excel 排序值。 */
  externalCategoryRanks?: Record<string, number>;
  /** Excel 首次出现顺序，用于“全部”视图。 */
  externalSortOrder?: number;
  /** Excel 中该产品的最优排序。 */
  externalSortRank?: number;
  /** 卡片核心作用（优先于 desc 展示） */
  cardSummary?: string;
  /** 厂商 / 公司 */
  company?: string;
  /** 帮助文档 */
  docsUrl?: string;
  /** 官方介绍或演示 */
  mediaUrl?: string;
  /** 官方截图 */
  screenshotUrl?: string;
  /** 公开版本文案 */
  versionLabel?: string;
  /** 最适合场景 */
  bestFor?: string;
  /** 产品详细介绍 */
  productIntro?: string;
  /** Excel「核心能力」拆分后的标签。 */
  coreCapabilities?: string[];
  /** Excel「站内使用指导」拆分后的步骤。 */
  usageGuide?: string[];
  /**
   * 交付形态：网页端可直接使用 vs 仅客户端（需下载安装）。
   * 缺省按 domain/externalToolDelivery 的静态表判定；此字段用于运营覆盖。
   */
  deliveryForm?: ToolDeliveryForm;
}

export interface PrototypeKbCollection {
  id: string;
  name: string;
  icon: string;
  desc?: string;
}

export interface PrototypeKbDocument {
  id: string;
  title: string;
  desc: string;
  collection: string;
  type: string;
  size: string;
  pages: number;
  clearance: string;
  indexed: boolean;
  chunks: number;
  tags: string[];
  updatedAt: string;
  author: string;
  chunkTexts?: string[];
}

export interface PrototypeAutomation {
  id: string;
  name: string;
  desc: string;
  agentId: string;
  skillIds: string[];
  schedule: string;
  enabled: boolean;
  lastRun: string;
}

