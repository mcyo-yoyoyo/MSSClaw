/**
 * [INPUT]: Agent 目录、上传材料、关联案例和互动状态。
 * [OUTPUT]: 导出 CatalogAgentDetailModal，展示案例、文件、版本和评论入口。
 * [POS]: Agent Hub 详情与运营预览共用文件树，并按成熟度提供使用入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { CatalogAgentMaterials } from './CatalogAgentMaterials';
import { MarketDetailTabs, type MarketDetailTab } from './MarketDetailTabs';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { GuestGateLock } from '@/components/auth/GuestGateLock';
import { AgentPortrait } from '@/components/brand/AgentPortrait';
import { CenterModal } from '@/components/center/CenterShell';
import { formatToolInvokes } from '@/domain/aiToolCategories';
import { assetCreatorName } from '@/domain/assetCreator';
import { getAgentBusinessLabel } from '@/domain/agentBusinessScenarios';
import {
  getAgentCapabilityTypeLabel,
  resolveAgentCapabilityTypes,
} from '@/domain/agentHubFilters';
import {
  resolveAgentLifecycle,
  resolveAgentPrimaryAction,
} from '@/domain/agentLifecycle';
import type { PrototypeAgentSeed } from '@/domain/prototype/types';
import type { PortalContentItem } from '@/domain/prototype/portalContent';
import { PackageFileTree } from '@/components/market/PackageFileTree';
import { downloadPackageBlob } from '@/api/blobApi';
import {
  ASSET_VISIBILITY_LABELS,
  getDeptLabel,
  getRegionLabel,
} from '@/domain/orgTaxonomy';
import { useContentEngagementStore } from '@/stores/contentEngagementStore';
import { requireLogin } from '@/stores/authGateStore';
import { useMarketFavoriteStore } from '@/stores/marketFavoriteStore';
import { useMarketplaceStore } from '@/stores/marketplaceStore';

type DetailTab = 'cases' | 'files' | 'versions' | 'comments';

const DETAIL_TABS: MarketDetailTab<DetailTab>[] = [
  { id: 'cases', label: '案例与方案包' },
  { id: 'files', label: '文件' },
  { id: 'versions', label: '版本' },
  { id: 'comments', label: '评论', badge: '即将开放' },
];

function nonEmpty(items?: Array<string | null | undefined>): string[] {
  return Array.from(new Set((items ?? []).map((item) => item?.trim()).filter(Boolean) as string[]));
}

function formatVersionLabel(value: string): string {
  return /^v/i.test(value) ? value : `v${value}`;
}

function formatVersionTime(value?: string): string {
  const raw = value?.trim();
  if (!raw) return '—';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const pad = (number: number) => String(number).padStart(2, '0');
  const ymd = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return dateOnly ? `${ymd} 00:00` : `${ymd} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function MetaRow({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <dt className="shrink-0 text-[11px] text-zinc-400">{label}</dt>
      <dd className="min-w-0 whitespace-pre-wrap break-words text-right text-[12px] font-medium leading-relaxed text-zinc-700">{value}</dd>
    </div>
  );
}

function BulletList({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="space-y-2">
      {items.map((item, index) => (
        <li key={`${item}-${index}`} className="flex items-start gap-2 text-[12px] leading-relaxed text-zinc-600">
          <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-sky-500" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="rounded-2xl border border-dashed border-zinc-200 bg-white px-4 py-8 text-center text-[12px] text-zinc-400">
      {text}
    </div>
  );
}

export function CatalogAgentDetailModal({
  agent,
  submittedCases = [],
  canRun,
  onClose,
  onRun,
  onToast,
  adminActions,
  asPage = false,
  pageHeaderAction,
}: {
  agent: PrototypeAgentSeed;
  submittedCases?: PortalContentItem[];
  canRun: boolean;
  onClose: () => void;
  onRun: (agent: PrototypeAgentSeed) => void;
  onToast: (msg: string) => void;
  adminActions?: {
    onEdit: () => void;
  };
  /** 资产详情页整页呈现：去掉遮罩和关闭按钮，返回由页面顶栏负责 */
  asPage?: boolean;
  /** 整页呈现时放在标题区右上角（原关闭按钮的位置），如分享按钮 */
  pageHeaderAction?: ReactNode;
}) {
  const [tab, setTab] = useState<DetailTab>('cases');
  const getEngagement = useContentEngagementStore((state) => state.get);
  const engagementById = useContentEngagementStore((state) => state.byId);
  const bumpDetail = useContentEngagementStore((state) => state.bumpDetail);
  const bumpDownload = useContentEngagementStore((state) => state.bumpDownload);
  const toggleLike = useContentEngagementStore((state) => state.toggleLike);
  const toggleDislike = useContentEngagementStore((state) => state.toggleDislike);
  const getVote = useContentEngagementStore((state) => state.userVote);
  const favorited = useMarketFavoriteStore((state) => state.isFavorite(agent.id, 'projects', 'agent'));
  const toggleFavorite = useMarketFavoriteStore((state) => state.toggle);
  const detailTrackedRef = useRef<string | null>(null);
  void engagementById;

  const engagement = getEngagement(agent.id);
  const vote = getVote(agent.id);
  const scopeLabel = ASSET_VISIBILITY_LABELS[agent.visibility ?? 'public'];
  const businessLabel = getAgentBusinessLabel(agent) || agent.bizLine || '通用业务任务';
  const deptLabel = agent.ownerDeptIds?.[0] ? getDeptLabel(agent.ownerDeptIds[0]) : '';
  const regionLabel = agent.ownerRegionIds?.[0] ? getRegionLabel(agent.ownerRegionIds[0]) : '';
  const maintainer = agent.maintainer || agent.publisher || agent.author;
  const version = agent.version?.trim() || 'V1.0';
  const updatedAt = agent.updatedAt?.trim() || '未记录';
  const createdAt = agent.createdAt?.trim() || '未记录';

  const lifecycle = resolveAgentLifecycle(agent);
  const hasDemo = Boolean(agent.demoUrl?.trim());
  const hasSolutionDoc = Boolean(agent.solutionDocUrl?.trim());
  const primaryAction = resolveAgentPrimaryAction({
    status: lifecycle,
    canRun,
    hasDemo,
    hasSolutionDoc,
  });

  const targetUsers = nonEmpty(agent.targetUsers);
  const capabilityTypeLabels = resolveAgentCapabilityTypes(agent).map(getAgentCapabilityTypeLabel);
  const headerTags = nonEmpty([
    businessLabel,
    targetUsers[0],
    ...capabilityTypeLabels,
  ]).slice(0, 5);

  const environment = agent.environment;
  const platforms = nonEmpty(
    environment?.platforms?.length ? environment.platforms : ['MSS AI提效平台'],
  );
  const usageModes = nonEmpty(environment?.usageModes);
  const environmentRequirements = nonEmpty(environment?.requirements);
  const configuration = nonEmpty(environment?.configuration);
  const hasEnvironmentMeta = Boolean(
    usageModes.length ||
      environment?.requiresCode !== undefined ||
      environment?.supportsAssistantImport !== undefined,
  );

  const packageBlob = agent.packageBlob;

  // 带管理操作的弹窗属于运营预览，不计入用户详情行为；整页呈现时由详情页记（区分直达）。
  const trackDetail = !adminActions && !asPage;
  useEffect(() => {
    if (!trackDetail || detailTrackedRef.current === agent.id) return;
    detailTrackedRef.current = agent.id;
    bumpDetail(agent.id, 'agent');
  }, [agent.id, bumpDetail, trackDetail]);

  /** 没有运营上传的执行包时不允许下载 */
  const handleDownload = async () => {
    const currentAgent = useMarketplaceStore.getState().agents.find((item) => item.id === agent.id) ?? agent;
    const packageBlob = currentAgent.packageBlob;
    if (!packageBlob) return;
    if (!adminActions) bumpDownload(currentAgent.id, 'agent');
    try {
      await downloadPackageBlob(packageBlob);
      onToast(`已下载执行包：${packageBlob.name}`);
    } catch {
      onToast('执行包下载失败，请稍后重试');
    }
  };

  const requestFavorite = () => {
    const item = {
      id: agent.id,
      kind: 'projects' as const,
      assetType: 'agent' as const,
      title: agent.name,
      icon: agent.icon || 'fa-robot',
    };
    const run = () => {
      const on = toggleFavorite(item);
      onToast(on ? `已收藏：${item.title}` : `已取消收藏：${item.title}`);
    };
    if (requireLogin('favorite', run)) run();
  };

  const copyText = async (text: string, success: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(success);
    } catch {
      onToast('复制失败，请检查浏览器剪贴板权限');
    }
  };

  const handleFeedback = () => {
    if (agent.feedbackUrl) {
      const opened = window.open(agent.feedbackUrl, '_blank', 'noopener,noreferrer');
      if (!opened) onToast('浏览器拦截了反馈页面，请允许弹窗后重试');
      return;
    }
    void copyText(
      `【${agent.name} 使用反馈】\n问题描述：\n期望结果：\n复现步骤：\n当前版本：${version}\n维护团队：${maintainer}`,
      '已复制反馈模板，可发送给维护团队',
    );
  };

  return (
    <CenterModal
      open
      title={agent.name}
      onClose={onClose}
      inline={asPage}
      size="2xl"
      header={
        <div className="shrink-0 border-b border-zinc-100 bg-white px-5 py-4 md:px-6">
          <div className="flex items-start gap-3.5">
            <AgentPortrait
              agentId={agent.id}
              name={agent.name}
              icon={agent.icon}
              avatarUrl={agent.avatarUrl}
              avatarPresetId={agent.avatarPresetId}
              size={54}
              className="shrink-0 rounded-2xl"
              title={agent.name}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="truncate text-[18px] font-semibold tracking-tight text-zinc-900">{agent.name}</h3>
                    <span
                      className={cn(
                        'rounded-md px-1.5 py-0.5 text-[10px] font-semibold',
                        (agent.visibility ?? 'public') === 'public'
                          ? 'bg-emerald-50 text-emerald-800'
                          : 'bg-sky-50 text-sky-800',
                      )}
                    >
                      {scopeLabel}
                    </span>
                    <span className="rounded-md bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-800">
                      {version}
                    </span>
                  </div>
                  <p className="mt-1.5 max-w-3xl text-[13px] leading-relaxed text-zinc-600">
                    {agent.desc || agent.valueProposition || '暂无功能简介'}
                  </p>
                </div>
                {asPage ? pageHeaderAction : (
                  <button
                    type="button"
                    onClick={onClose}
                    className="shrink-0 rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700"
                    aria-label="关闭"
                  >
                    <i className="fa-solid fa-xmark text-[14px]" />
                  </button>
                )}
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {deptLabel ? (
                  <span className="rounded-md bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-800">{deptLabel}</span>
                ) : null}
                {regionLabel ? (
                  <span className="rounded-md bg-teal-50 px-1.5 py-0.5 text-[10px] font-medium text-teal-800">{regionLabel}</span>
                ) : null}
                {headerTags.map((tag, index) => (
                  <span
                    key={tag}
                    className={cn(
                      'rounded-md px-1.5 py-0.5 text-[10px] font-medium',
                      index === 0
                        ? 'bg-amber-50 text-amber-800'
                        : index === 1 && targetUsers.length
                          ? 'bg-sky-50 text-sky-800'
                          : 'bg-zinc-100 text-zinc-600',
                    )}
                  >
                    {tag}
                  </span>
                ))}
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-zinc-400">
                <span>维护：{maintainer}</span>
                <span>更新：{updatedAt}</span>
                <span>{formatToolInvokes(engagement.views)} 次查看</span>
                <span>{formatToolInvokes(engagement.downloads)} 次下载</span>
                <span>{formatToolInvokes(engagement.likes)} 次点赞</span>
              </div>
            </div>
          </div>
        </div>
      }
    >
      <div className="grid min-h-full grid-cols-1 md:grid-cols-[minmax(0,1fr)_248px]">
        <main className="min-w-0 md:border-r md:border-zinc-100">
          <MarketDetailTabs
            label="Agent 详情导航"
            tabs={DETAIL_TABS}
            activeTab={tab}
            onSelect={setTab}
            className="sticky top-0 z-20 bg-white/95 backdrop-blur"
          />

          <div className="min-h-[520px] bg-zinc-50/40 px-4 py-4 md:px-5 md:py-5">
            {tab === 'cases' ? (
              <CatalogAgentMaterials agent={agent} submittedCases={submittedCases} onDownloadPackage={handleDownload} />
            ) : null}

            {tab === 'files' ? (
              packageBlob ? (
                <PackageFileTree source={packageBlob} allowOpsInspection={Boolean(adminActions)} />
              ) : (
                <EmptyHint text="暂无上传的执行包" />
              )
            ) : null}

            {tab === 'versions' ? (
              <div className="overflow-x-auto rounded-2xl border border-zinc-200/80 bg-white p-4">
                <table className="w-full min-w-[520px] text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-zinc-100 text-[11px] text-zinc-400">
                      <th className="px-2 py-2 font-semibold">版本号</th>
                      <th className="px-2 py-2 font-semibold">版本说明</th>
                      <th className="px-2 py-2 font-semibold">更新时间</th>
                      <th className="px-2 py-2 font-semibold">状态</th>
                      <th className="px-2 py-2 font-semibold">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="px-2 py-2.5 font-mono font-semibold text-zinc-800">
                        {formatVersionLabel(version)}
                      </td>
                      <td className="px-2 py-2.5 text-zinc-600">
                        {agent.versionSummary?.trim() || '当前线上版本'}
                      </td>
                      <td className="px-2 py-2.5 tabular-nums text-zinc-500">
                        {formatVersionTime(agent.updatedAt || agent.createdAt)}
                      </td>
                      <td className="px-2 py-2.5">
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                          生效
                        </span>
                      </td>
                      <td className="px-2 py-2.5">
                        <button
                          type="button"
                          onClick={handleDownload}
                          disabled={!packageBlob}
                          className={cn(
                            'text-[11px] font-semibold',
                            packageBlob ? 'text-sky-700 hover:underline' : 'cursor-not-allowed text-zinc-300',
                          )}
                        >
                          下载
                        </button>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            ) : null}

            {tab === 'comments' ? (
              <div className="flex min-h-[240px] flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-200 bg-zinc-50/60 px-6 py-12 text-center">
                <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-zinc-100 text-zinc-400">
                  <i className="fa-solid fa-comment-dots text-[18px]" />
                </span>
                <p className="text-[14px] font-semibold text-zinc-800">评论功能即将开放</p>
                <p className="mt-1.5 max-w-sm text-[12px] leading-relaxed text-zinc-500">
                  当前暂不提供评分与留言；上线后可在此查看使用反馈。
                </p>
                <span className="mt-3 rounded-md bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-400">
                  即将开放
                </span>
              </div>
            ) : null}
          </div>
        </main>

        <aside className="order-first border-b border-zinc-100 bg-white md:order-none md:border-b-0">
          <div className="space-y-4 p-4 md:sticky md:top-0">
            <section>
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-zinc-400">开始使用</p>
              <button
                type="button"
                disabled={Boolean(primaryAction.disabledHint)}
                onClick={() => {
                  if (primaryAction.disabledHint) return;
                  if (primaryAction.id === 'experience') {
                    onRun(agent);
                    return;
                  }
                  const url =
                    primaryAction.id === 'demo' ? agent.demoUrl : agent.solutionDocUrl;
                  if (!url) return;
                  const opened = window.open(url, '_blank', 'noopener,noreferrer');
                  if (!opened) onToast('浏览器拦截了新窗口，请允许弹窗后重试');
                }}
                className={cn(
                  'relative flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[12px] font-semibold transition',
                  primaryAction.disabledHint
                    ? 'cursor-not-allowed bg-zinc-100 text-zinc-400'
                    : 'bg-zinc-900 text-white hover:bg-zinc-800',
                )}
              >
                <i className={cn('fa-solid text-[10px]', primaryAction.icon)} />
                {primaryAction.label}
                {primaryAction.id === 'experience' ? <GuestGateLock /> : null}
              </button>
              {primaryAction.disabledHint ? (
                <p className="mt-2 text-[10px] leading-relaxed text-zinc-400">
                  {primaryAction.disabledHint}
                </p>
              ) : null}
            </section>

            <div className="grid grid-cols-2 gap-2 md:grid-cols-1">
              {!adminActions ? (
                <>
                  <button type="button" onClick={requestFavorite} className="relative inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-50">
                    <i className={cn('text-[10px]', favorited ? 'fa-solid fa-star text-amber-500' : 'fa-regular fa-star text-zinc-400')} />
                    {favorited ? '已收藏' : '收藏'}
                    <GuestGateLock />
                  </button>
                  <button
                    type="button"
                    onClick={handleDownload}
                    disabled={!packageBlob}
                    className={cn(
                      'inline-flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-[11px] font-medium transition',
                      packageBlob
                        ? 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                        : 'cursor-not-allowed border-zinc-200 bg-zinc-50 text-zinc-300',
                    )}
                  >
                    <i className={cn('fa-solid fa-download text-[10px]', packageBlob ? 'text-zinc-400' : 'text-zinc-300')} />
                    下载资源包
                  </button>
                </>
              ) : null}
              <button
                type="button"
                disabled={!agent.installCommand}
                onClick={() => agent.installCommand && void copyText(agent.installCommand, '安装命令已复制')}
                className={cn(
                  'inline-flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-[11px] font-medium transition',
                  agent.installCommand
                    ? 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                    : 'cursor-not-allowed border-zinc-100 bg-zinc-50 text-zinc-300',
                )}
              >
                <i className="fa-solid fa-terminal text-[10px]" />
                {agent.installCommand ? '复制安装命令' : '暂无安装命令'}
              </button>
              <button type="button" onClick={handleFeedback} className="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-50">
                <i className="fa-regular fa-message text-[10px] text-zinc-400" />
                反馈建议
              </button>
              {adminActions ? (
                <button type="button" onClick={adminActions.onEdit} className="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-50 md:col-span-1">
                  <i className="fa-solid fa-pen text-[10px] text-zinc-400" />
                  编辑 Agent
                </button>
              ) : null}
            </div>

            <section className="rounded-2xl border border-zinc-200/80 bg-zinc-50/60 p-3">
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-zinc-400">关键状态</p>
              <dl className="divide-y divide-zinc-200/70">
                <MetaRow label="当前版本" value={version} />
                <MetaRow label="更新时间" value={updatedAt} />
                <MetaRow label="创建时间" value={createdAt} />
                <MetaRow label="适配平台" value={platforms.join('、')} />
                {environment?.adaptationProcess?.trim() ? <MetaRow label="适配流程" value={environment.adaptationProcess} /> : null}
                <MetaRow label="开放范围" value={scopeLabel} />
                <MetaRow label="创建人" value={assetCreatorName(agent)} />
                <MetaRow label="维护团队" value={maintainer} />
              </dl>
              {agent.versionSummary?.trim() ? (
                <p className="mt-2 border-t border-zinc-200/70 pt-2 text-[11px] leading-relaxed text-zinc-500">
                  {agent.versionSummary}
                </p>
              ) : null}
            </section>

            {hasEnvironmentMeta || environmentRequirements.length || configuration.length ? (
              <details className="rounded-2xl border border-zinc-200/80 bg-white p-3">
                <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-[0.1em] text-zinc-400">
                  运行环境
                </summary>
                <div className="mt-2 space-y-3">
                  {hasEnvironmentMeta ? (
                    <dl className="divide-y divide-zinc-100">
                      <MetaRow label="使用方式" value={usageModes.join('、') || null} />
                      <MetaRow
                        label="代码能力"
                        value={environment?.requiresCode === undefined ? null : environment.requiresCode ? '需要' : '不需要'}
                      />
                      <MetaRow
                        label="员工助手导入"
                        value={
                          environment?.supportsAssistantImport === undefined
                            ? null
                            : environment.supportsAssistantImport
                              ? '支持'
                              : '暂不支持'
                        }
                      />
                    </dl>
                  ) : null}
                  {environmentRequirements.length ? (
                    <div>
                      <p className="mb-1.5 text-[11px] font-semibold text-zinc-500">环境要求</p>
                      <BulletList items={environmentRequirements} />
                    </div>
                  ) : null}
                  {configuration.length ? (
                    <div>
                      <p className="mb-1.5 text-[11px] font-semibold text-zinc-500">配置要求</p>
                      <BulletList items={configuration} />
                    </div>
                  ) : null}
                </div>
              </details>
            ) : null}

            <section className="rounded-2xl border border-zinc-200/80 bg-white p-3">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div>
                  <p className="text-[13px] font-semibold tabular-nums text-zinc-800">{formatToolInvokes(engagement.downloads)}</p>
                  <p className="mt-0.5 text-[9px] text-zinc-400">下载</p>
                </div>
                <div>
                  <p className="text-[13px] font-semibold tabular-nums text-zinc-800">{formatToolInvokes(engagement.likes)}</p>
                  <p className="mt-0.5 text-[9px] text-zinc-400">点赞</p>
                </div>
                <div>
                  <p className="text-[13px] font-semibold tabular-nums text-zinc-800">{formatToolInvokes(engagement.dislikes)}</p>
                  <p className="mt-0.5 text-[9px] text-zinc-400">点踩</p>
                </div>
              </div>
              {!adminActions ? (
                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-zinc-100 pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      const contentId = agent.id;
                      const run = () => toggleLike(contentId, 'agent');
                      if (requireLogin('like', run)) run();
                    }}
                    className={cn(
                      'relative inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium transition',
                      vote === 'like' ? 'bg-sky-50 text-sky-700' : 'bg-zinc-50 text-zinc-500 hover:bg-zinc-100',
                    )}
                    aria-pressed={vote === 'like'}
                  >
                    <i className="fa-solid fa-thumbs-up text-[10px]" /> 点赞
                    <GuestGateLock />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const contentId = agent.id;
                      const run = () => toggleDislike(contentId, 'agent');
                      if (requireLogin('dislike', run)) run();
                    }}
                    className={cn(
                      'relative inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium transition',
                      vote === 'dislike' ? 'bg-zinc-200 text-zinc-800' : 'bg-zinc-50 text-zinc-500 hover:bg-zinc-100',
                    )}
                    aria-pressed={vote === 'dislike'}
                  >
                    <i className="fa-solid fa-thumbs-down text-[10px]" /> 点踩
                    <GuestGateLock />
                  </button>
                </div>
              ) : null}
            </section>
          </div>
        </aside>
      </div>
    </CenterModal>
  );
}
