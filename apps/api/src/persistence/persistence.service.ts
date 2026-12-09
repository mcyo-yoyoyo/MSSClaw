/**
 * [INPUT]: 读取目录、工作区、互动数据和版本包。
 * [OUTPUT]: 提供目录读写与运营记录，按表格创建草稿并保存精选选择。
 *           互动限流分两桶：浏览按「访客 + 内容」每分钟限流，其他行为按访客总量限流。
 * [POS]: 目录控制器经此服务在数据库事务中执行单条变更。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { BlobStoreService } from './blob-store.service';
import { readSkillPackage } from './read-blob';
import { assertSkillSnapshotAccess } from './skill-snapshot-access';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Optional,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { skillDisplayName } from '../data/skill-display-name';
import { findWorkspace } from '../workspaces/workspace-setting';
import { PrismaService } from '../prisma/prisma.service';
import type { MarketplacePayload } from './marketplace-center-sync';
import { readChats, writeChats } from './chat-session-store';
import { hasPendingApproval, readPortalContent, writePortalContent } from './operations-store';
import {
  createAsset,
  deleteAsset,
  readAsset,
  readAssetIds,
  catalogScope,
  type CatalogViewer,
  readAssets,
  readToolCatalogMeta,
  replaceAssets,
  updateAsset,
  writeToolCatalogMeta,
  type AssetKind,
  type OrgScopeWhere,
  type ToolCatalogMeta,
} from './asset-catalog';
import { SUPER_ADMIN_ROLE } from './identity-store';
import { appendOperationLogs, type OperationActor } from './operation-log';
import {
  MARKET_AGENT_BUSINESS_SCENARIO,
  MARKET_SKILL_BUSINESS_SCENARIO,
  SEED_MARKET_ENGAGEMENT_STATIC_CONTENT_IDS,
} from '../data/market-doc-seeds';
import { patchSkillSheetMetadata, skillVersionKey } from './skill-sheet-update';
import { portalAnalyticsDateKey } from './portal-analytics-time';

export type { MarketplacePayload };

/**
 * 原 center_record 里的工具目录单例。第 3 期起工具在 tool 表，这两个值只用于
 * 看板把工具表拼成旧的「全局工具记录」形状（portal-analytics readCenterRows）。
 */
export const GLOBAL_TOOLS_RECORD_ID = 'global-tools';
export const GLOBAL_TOOLS_RECORD_KIND = 'tool-catalog';

/** 货架快照里的资产列表与资产表的对应关系 */
const MARKETPLACE_ASSET_LISTS = [
  ['agents', 'agent'],
  ['skills', 'skill'],
  ['automations', 'automation'],
  ['kbDocs', 'kbDoc'],
] as const satisfies ReadonlyArray<readonly [keyof MarketplacePayload, AssetKind]>;

/** 目录单条接口的路径段。字段形状与货架快照里的同一类资产相同。writeMenu 是新建、修改、删除要求的菜单权限。 */
const CATALOG_RESOURCES = {
  agents: { kind: 'agent', listKey: 'agents', writeMenu: 'agents' },
  skills: { kind: 'skill', listKey: 'skills', writeMenu: 'skills' },
  tools: { kind: 'tool', listKey: 'tools', writeMenu: 'tools' },
  'kb-docs': { kind: 'kbDoc', listKey: 'kbDocs', writeMenu: 'kb' },
  automations: { kind: 'automation', listKey: 'automations', writeMenu: 'automation' },
} as const satisfies Record<string, { kind: AssetKind; listKey: string; writeMenu: string }>;

export type { CatalogViewer };

export function catalogResource(segment: string): { kind: AssetKind; listKey: string; writeMenu: string } {
  const spec = CATALOG_RESOURCES[segment as keyof typeof CATALOG_RESOURCES];
  if (!spec) throw new NotFoundException('catalog_resource_not_found');
  return spec;
}

export interface GlobalToolsPayload {
  tools: unknown[];
  externalCatalogVersion?: string;
  internalCatalogVersion?: string;
  /** 首次初始化完成后写入；旧 workspace 数据迁移不会设置它。 */
  initialized?: boolean;
  initializedAt?: string;
  /** 仅用于说明 singleton 是从旧 workspace 快照迁来的。 */
  migratedAt?: string;
}

/** 收藏写入时带的展示快照（个人收藏清单直接显示它） */
export interface FavoriteSnapshot {
  shelfKind: string;
  /** 旧收藏没有资产类型时为空串 */
  assetType: string;
  assetId: string;
  title: string;
  icon?: string | null;
  logoUrl?: string | null;
  note?: string | null;
}

/** 每人最多保留的收藏数（沿用前端上限）；超出时淘汰最早的收藏，计数随之减一 */
export const MAX_FAVORITES = 40;

export interface PortalContentPayload {
  items?: unknown[];
  /** 乐观锁版本；客户端 PUT 时带 expectedRevision */
  revision?: number;
  expectedRevision?: number;
}

export interface InboxMessageInput {
  id: string;
  kind: string;
  title: string;
  body: string;
  fromUserId?: string;
  fromName: string;
  toUserId: string;
  createdAt?: string;
  meta?: Record<string, unknown>;
}

export type MarketEngagementAction =
  | 'detail'
  /** 打开带有效分享编号的链接；看板「分享链接进入浏览数」只数它 */
  | 'detail_direct'
  /** 点击详情页的分享按钮；只记事件，不进 market_engagement_stat */
  | 'share'
  | 'view'
  | 'use'
  | 'redirect'
  | 'download'
  | 'favorite'
  | 'unfavorite'
  | 'like'
  | 'unlike'
  | 'dislike';

// `undislike` is kept as a wire-level cancellation alias. It is intentionally not
// exposed by the existing toggle UI, but accepting it makes imported event streams
// explicit instead of encoding cancellations as a second positive vote.
export type MarketEngagementEventAction =
  | MarketEngagementAction
  | 'undislike'
  | 'favorite_cancel'
  | 'like_cancel'
  | 'dislike_cancel'
  | 'call';

export const MARKET_ENGAGEMENT_EVENT_ACTIONS = new Set<MarketEngagementEventAction>([
  'detail',
  'detail_direct',
  'share',
  'view',
  'use',
  'redirect',
  'download',
  'favorite',
  'unfavorite',
  'like',
  'unlike',
  'dislike',
  'undislike',
  'favorite_cancel',
  'like_cancel',
  'dislike_cancel',
  'call',
]);

const MARKET_ENGAGEMENT_EVENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const MARKET_SHARE_CODE_RE = /^[a-f0-9]{16}$/;
const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MARKET_ENGAGEMENT_RATE_WINDOW_MS = 60_000;
const MARKET_ENGAGEMENT_VISITOR_RATE_LIMIT = 60;
const MARKET_ENGAGEMENT_DAILY_VISITOR_LIMIT = 500;
/** 浏览单独限流：同一访客对同一内容每分钟最多记几次，只挡刷新刷量 */
const MARKET_ENGAGEMENT_VIEW_RATE_LIMIT = 10;
/** 浏览类动作；request: 前缀是事务内尚未改写的同一条事件 */
const MARKET_ENGAGEMENT_VIEW_ACTIONS = ['view', 'detail', 'detail_direct'];
const MARKET_ENGAGEMENT_VIEW_EVENT_ACTIONS = [
  ...MARKET_ENGAGEMENT_VIEW_ACTIONS,
  ...MARKET_ENGAGEMENT_VIEW_ACTIONS.map((action) => `request:${action}`),
];
const MARKET_ENGAGEMENT_STATIC_CONTENT_IDS = new Set<string>(
  SEED_MARKET_ENGAGEMENT_STATIC_CONTENT_IDS,
);

function optionalTrimmedString(value: unknown, errorCode: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new BadRequestException(errorCode);
  return value.trim();
}

export function dedupeMarketplaceTools(source: unknown[] | undefined): {
  tools: unknown[];
  changed: boolean;
} {
  const tools = Array.isArray(source) ? source : [];
  const seenIds = new Set<string>();
  let changed = false;
  const deduped = tools.filter((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return true;
    const id = typeof (raw as Record<string, unknown>).id === 'string'
      ? String((raw as Record<string, unknown>).id).trim()
      : '';
    if (!id) return true;
    if (seenIds.has(id)) {
      changed = true;
      return false;
    }
    seenIds.add(id);
    return true;
  });
  return { tools: deduped, changed };
}

type FavoriteTx = Prisma.TransactionClient;

/**
 * 写一条收藏。旧收藏没有资产类型（空串），和带类型的同一资产视为同一条：
 * 收藏时把旧行换成带类型的行（保留备注和收藏时间），取消时两种都删。
 */
async function writeFavoriteRow(
  tx: FavoriteTx,
  memberId: string,
  contentId: string,
  favorite: FavoriteSnapshot,
  active: boolean,
): Promise<void> {
  const sameAsset = {
    memberId,
    shelfKind: favorite.shelfKind,
    assetId: favorite.assetId,
    ...(favorite.assetType ? { assetType: { in: [favorite.assetType, ''] } } : {}),
  };
  if (!active) {
    await tx.marketFavorite.deleteMany({ where: sameAsset });
    return;
  }
  const existing = await tx.marketFavorite.findFirst({ where: sameAsset, orderBy: { assetType: 'desc' } });
  const snapshot = {
    contentId,
    title: favorite.title,
    icon: favorite.icon ?? null,
    logoUrl: favorite.logoUrl ?? null,
    ...(favorite.note !== undefined ? { note: favorite.note } : {}),
  };
  if (existing && existing.assetType === favorite.assetType) {
    await tx.marketFavorite.update({
      where: { memberId_shelfKind_assetType_assetId: { memberId, shelfKind: favorite.shelfKind, assetType: favorite.assetType, assetId: favorite.assetId } },
      data: snapshot,
    });
    return;
  }
  if (existing) await tx.marketFavorite.deleteMany({ where: sameAsset });
  await tx.marketFavorite.create({
    data: {
      memberId,
      shelfKind: favorite.shelfKind,
      assetType: favorite.assetType,
      assetId: favorite.assetId,
      ...snapshot,
      note: favorite.note ?? existing?.note ?? null,
      createdAt: existing?.createdAt ?? new Date(),
    },
  });
}

/** 超过收藏上限时淘汰最早的收藏；某个内容因此不再被收藏，计数减一并记一条取消收藏事实。 */
async function evictOldFavorites(
  tx: FavoriteTx,
  memberId: string,
  fact: { dateKey: string; visitorHash: string; visitorType: string; occurredAt: Date },
): Promise<void> {
  const evicted = await tx.marketFavorite.findMany({
    where: { memberId },
    orderBy: { createdAt: 'desc' },
    skip: MAX_FAVORITES,
  });
  for (const row of evicted) {
    await tx.marketFavorite.delete({
      where: { memberId_shelfKind_assetType_assetId: { memberId, shelfKind: row.shelfKind, assetType: row.assetType, assetId: row.assetId } },
    });
    if (await tx.marketFavorite.count({ where: { memberId, contentId: row.contentId } })) continue;
    const decremented = await tx.marketEngagement.updateMany({
      where: { contentId: row.contentId },
      data: { favorites: { increment: -1 } },
    });
    if (!decremented.count) continue;
    await tx.marketEngagementEvent.create({
      data: {
        contentId: row.contentId,
        assetType: row.assetType || 'unknown',
        action: 'favorite_cancel',
        ...fact,
      },
    });
  }
}

@Injectable()
export class PersistenceService {
  /** 行为写事务按进程排队：上限检查是先计数再插入，排队后同一实例内的并发请求不会一起穿过上限。 */
  private marketEngagementWriteTail: Promise<void> = Promise.resolve();

  constructor(private readonly prisma: PrismaService, @Optional() private readonly blobs?: BlobStoreService) {}

  getSessions(memberId: string) {
    return readChats(this.prisma, memberId).then((chats) => ({ chats }));
  }

  putSessions(memberId: string, chats: unknown) {
    return writeChats(this.prisma, memberId, chats);
  }

  async getInboxMessages(workspaceId: string, userId: string) {
    const [messages, states] = await Promise.all([
      this.prisma.inboxMessageRecord.findMany({
        where: { toUserId: { in: [userId, '*'] } },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.inboxUserMessageState.findMany({ where: { userId } }),
    ]);
    const stateByMessage = new Map(states.map((state) => [state.messageId, state]));
    return {
      messages: messages
        .filter((message) => !stateByMessage.get(message.id)?.deletedAt)
        .map((message) => ({
          ...message,
          createdAt: message.createdAt.toISOString(),
          read: Boolean(stateByMessage.get(message.id)?.readAt),
        })),
    };
  }

  async createInboxMessage(workspaceId: string, input: InboxMessageInput) {
    const message = await this.prisma.inboxMessageRecord.upsert({
      where: { id: input.id },
      create: {
        id: input.id,
        kind: input.kind,
        title: input.title,
        body: input.body,
        fromUserId: input.fromUserId,
        fromName: input.fromName,
        toUserId: input.toUserId,
        createdAt: input.createdAt ? new Date(input.createdAt) : new Date(),
        meta: input.meta ? (input.meta as Prisma.InputJsonValue) : Prisma.JsonNull,
      },
      update: {},
    });
    return { ...message, createdAt: message.createdAt.toISOString(), read: false };
  }

  async markInboxMessageRead(workspaceId: string, userId: string, messageId: string) {
    await this.prisma.inboxUserMessageState.upsert({
      where: { userId_messageId: { userId, messageId } },
      create: { userId, messageId, readAt: new Date() },
      update: { readAt: new Date(), deletedAt: null },
    });
    return { ok: true };
  }

  async markAllInboxMessagesRead(workspaceId: string, userId: string) {
    const messages = await this.prisma.inboxMessageRecord.findMany({
      where: { toUserId: { in: [userId, '*'] } },
      select: { id: true },
    });
    await this.prisma.$transaction(
      messages.map(({ id: messageId }) =>
        this.prisma.inboxUserMessageState.upsert({
          where: { userId_messageId: { userId, messageId } },
          create: { userId, messageId, readAt: new Date() },
          update: { readAt: new Date() },
        }),
      ),
    );
    return { ok: true, count: messages.length };
  }

  async deleteInboxMessageForUser(workspaceId: string, userId: string, messageId: string) {
    await this.prisma.inboxUserMessageState.upsert({
      where: { userId_messageId: { userId, messageId } },
      create: { userId, messageId, deletedAt: new Date() },
      update: { deletedAt: new Date() },
    });
    return { ok: true };
  }

  async getMarketplace(workspaceId: string): Promise<MarketplacePayload | null> {
    // 平台空间还没建出来时（全新库、只是有人打开了页面）不播种任何东西。
    if (!(await findWorkspace(this.prisma))) return null;
    return this.readMarketplace(workspaceId);
  }

  private async readMarketplace(_workspaceId: string): Promise<MarketplacePayload> {
    const global = await this.getGlobalTools();
    const [agents, skills, automations, kbDocs] = await Promise.all(
      MARKETPLACE_ASSET_LISTS.map(([, kind]) => readAssets(this.prisma, kind)),
    );
    // 补业务场景、Skill Hub 精选默认值；只在确有变化时写回（replaceAssets 只重写变了的行）。
    const enriched = this.enrichMarketplaceMetadata({ agents, skills, tools: [], automations, kbDocs });
    if (enriched.changed) {
      // 读取时只回填缺省列，不能用先前查询的整份 Skill 快照覆盖新版本。
      await this.prisma.$transaction(async tx => {
        for (const kind of ['agent', 'skill'] as const) {
          const rows = kind === 'skill' ? skills : agents;
          const enrichedRows = (kind === 'skill' ? enriched.payload.skills : enriched.payload.agents) as Record<string, unknown>[];
          for (const [index, row] of rows.entries()) {
            if (row === enrichedRows[index]) continue;
            const { businessScenarioId, featuredInMssMarket } = enrichedRows[index];
            const id = String(row.id);
            if (!row.businessScenarioId && typeof businessScenarioId === 'string') {
              const args = { where: { id, businessScenarioId: (row.businessScenarioId ?? null) as string | null }, data: { businessScenarioId } };
              if (kind === 'skill') await tx.skill.updateMany(args);
              else await tx.agent.updateMany(args);
            }
            if (kind === 'skill' && row.featuredInMssMarket == null && typeof featuredInMssMarket === 'boolean') {
              await tx.skill.updateMany({
                where: { id, featuredInMssMarket: null, featuredInDoTask: (row.featuredInDoTask ?? null) as boolean | null },
                data: { featuredInMssMarket },
              });
            }
          }
        }
      });
    }
    return {
      ...enriched.payload,
      tools: global.tools,
      externalCatalogVersion: global.externalCatalogVersion,
      internalCatalogVersion: global.internalCatalogVersion,
    };
  }

  /** 部署级工具目录只读取数据库；空库通过导入或后台维护建立目录。 */
  async getGlobalTools(): Promise<GlobalToolsPayload> {
    const meta = (await readToolCatalogMeta(this.prisma)) ?? {};
    const tools = await readAssets(this.prisma, 'tool');
    return { ...meta, tools, initialized: meta.initialized === true || Boolean(meta.initializedAt) };
  }

  /** 写入部署级工具目录；PUT 是一次完整快照替换。 */
  async putGlobalTools(input: unknown, actor?: OperationActor): Promise<GlobalToolsPayload> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('tools_payload_required');
    }
    const source = input as Record<string, unknown>;
    if (!Array.isArray(source.tools)) throw new BadRequestException('tools_array_required');

    await this.prisma.$transaction(tx => this.replaceGlobalTools(tx, source, actor));
    return this.getGlobalTools();
  }

  private async replaceGlobalTools(tx: Prisma.TransactionClient, source: Record<string, unknown>, actor?: OperationActor) {
    const current = (await readToolCatalogMeta(tx)) ?? {};
    const meta: ToolCatalogMeta = {
      ...current,
      initialized: true,
      initializedAt: current.initializedAt || new Date().toISOString(),
      ...(typeof source.externalCatalogVersion === 'string'
        ? { externalCatalogVersion: source.externalCatalogVersion }
        : {}),
      ...(typeof source.internalCatalogVersion === 'string'
        ? { internalCatalogVersion: source.internalCatalogVersion }
        : {}),
    };
    const tools = dedupeMarketplaceTools(source.tools as unknown[]).tools;
    const changes = await replaceAssets(tx, 'tool', tools);
    await writeToolCatalogMeta(tx, meta);
    await appendOperationLogs(tx, actor, 'tool', changes);
  }

  /**
   * 整份快照写入：请求里带了哪个列表就整份替换哪张表，省略的列表保持不变
   * （旧客户端省略列表不等于清空货架）。tools 走部署级工具目录。
   */
  async putMarketplace(workspaceId: string, payload: MarketplacePayload, actor?: OperationActor) {
    if (Array.isArray(payload?.skills)) {
      for (const skill of payload.skills) await this.validateExecutableSkill(skill);
    }
    await this.prisma.$transaction(async tx => {
      if (Array.isArray(payload?.skills)) {
        // 快照校验与整表替换共享锁，单条目录更新必须等本事务结束。
        await tx.$executeRaw`LOCK TABLE "skill" IN SHARE ROW EXCLUSIVE MODE`;
        const existing = await readAssets(tx, 'skill');
        await assertSkillSnapshotAccess(tx, existing, payload.skills, actor);
        const nextIds = new Set(payload.skills.map((item) => (item as { id?: string })?.id));
        const removed = existing.filter((item) => !nextIds.has(item.id as string));
        if (removed.length) {
          if (
            removed.some((skill) => skill.published) ||
            (await hasPendingApproval(tx, 'skill', removed.map((skill) => String(skill.id))))
          ) {
            throw new ConflictException('仅可删除已下架且无待处理审批的 Skill，请刷新后重试');
          }
          // 删掉的 Skill 同时从 Agent 编排里摘掉
          const removedIds = new Set(removed.map((skill) => String(skill.id)));
          const agents = payload.agents ?? (await readAssets(tx, 'agent'));
          payload = {
            ...payload,
            agents: agents.map((item) => {
              const agent = item as Record<string, unknown>;
              return { ...agent, skillIds: Array.isArray(agent.skillIds) ? agent.skillIds.filter((id) => !removedIds.has(String(id))) : [] };
            }),
          };
        }
      }
      const hasTools = Array.isArray(payload?.tools);
      const next = this.enrichMarketplaceMetadata({ ...payload, tools: hasTools ? payload.tools : [] }).payload;
      if (hasTools) {
        await this.replaceGlobalTools(tx, {
          tools: next.tools,
          externalCatalogVersion: payload.externalCatalogVersion,
          internalCatalogVersion: payload.internalCatalogVersion,
        }, actor);
      }
      for (const [key, kind] of MARKETPLACE_ASSET_LISTS) {
        if (!Array.isArray(payload?.[key])) continue;
        const changes = await replaceAssets(tx, kind, next[key] as unknown[]);
        if (kind === 'skill' || kind === 'agent') await appendOperationLogs(tx, actor, kind, changes);
      }
    });
    return this.readMarketplace(workspaceId);
  }

  /** 目录列表：只读这一类的现存行，不回写精选默认值。 */
  async listCatalog(segment: string, viewer: CatalogViewer): Promise<Record<string, unknown[]>> {
    const spec = catalogResource(segment);
    return { [spec.listKey]: await readAssets(this.prisma, spec.kind, catalogScope(spec.kind, viewer)) };
  }

  async getCatalogItem(segment: string, id: string, viewer: CatalogViewer): Promise<Record<string, unknown>> {
    const spec = catalogResource(segment);
    const item = await readAsset(this.prisma, spec.kind, id, catalogScope(spec.kind, viewer));
    if (!item) throw new NotFoundException('catalog_not_found');
    return spec.kind === 'agent' ? this.withLinkedSkills(item) : item;
  }

  private async validateExecutableSkill(body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('invalid_skill');
    const input = body as Record<string, unknown>;
    for (const item of [input, ...(Array.isArray(input.versions) ? input.versions : [])]) {
      if (!item || typeof item !== 'object') throw new BadRequestException('invalid_skill_version');
      const mode = item.executionMode;
      if (mode === undefined || mode === 'prompt') continue;
      if (mode !== 'script' && mode !== 'agent') throw new BadRequestException('invalid_execution_mode');
      await readSkillPackage(this.blobs!, mode, item.packageBlob);
    }
  }

  async createCatalogItem(segment: string, body: unknown, actor?: OperationActor): Promise<Record<string, unknown>> {
    const spec = catalogResource(segment);
    if (spec.kind === 'skill') await this.validateExecutableSkill(body);
    const item = await this.prisma.$transaction((tx) => createAsset(tx, spec.kind, this.catalogBody(body)));
    await this.logCatalogChange(actor, spec.kind, 'create', item);
    return spec.kind === 'agent' ? this.withLinkedSkills(item) : item;
  }

  async createSkillFromSheet(body: unknown, actor: OperationActor, userId: string) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('缺少 Skill 明细');
    const record = body as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim().normalize('NFC') : '';
    if (!name) throw new BadRequestException('缺少 Skill 名称');
    const stamp = new Date().toISOString();
    const metadata = Object.fromEntries(
      ['sourceLabel', 'sourceType', 'author', 'ownerDeptIds', 'ownerRegionId', 'ownerRegionIds',
        'businessScenarioId', 'nameEn', 'command', 'visibility', 'callable', 'featuredInMssMarket',
        'tags', 'searchKeywords', 'usageNotes'].filter(key => key in record && record[key] !== undefined).map(key => [key, record[key]]),
    );
    const rawVersion = typeof record.version === 'string' ? record.version.trim() : '';
    if (record.version !== undefined && !skillVersionKey(rawVersion)) {
      throw new BadRequestException('invalid_skill_version');
    }
    const draftId = `skill-import-${randomUUID()}`;
    const draft = {
      desc: '', category: 'office', command: '', version: rawVersion || '1.0.0', author: '', connector: '',
      callable: false, featuredInMssMarket: false, invokes: 0, icon: 'fa-cube', tags: [], visibility: 'org', ...metadata,
      id: draftId,
      name, nameZh: name, published: false, publisherUserId: userId, publisher: actor.name,
      updatedBy: actor.name, createdAt: stamp, updatedAt: stamp,
    };
    return this.prisma.$transaction(async tx => {
      // 新建会重排整张目录。先锁后查，确保并行导入不能同时通过同名检查。
      await tx.$executeRaw`LOCK TABLE "skill" IN SHARE ROW EXCLUSIVE MODE`;
      const names = await tx.skill.findMany({
        select: { id: true, name: true, nameZh: true, nameEn: true, command: true },
      });
      if (names.some(entry => skillDisplayName(entry).normalize('NFC') === name)) {
        throw new ConflictException('该 Skill 名称已存在');
      }
      const item = await createAsset(tx, 'skill', draft);
      await appendOperationLogs(tx, actor, 'skill', [{ action: 'create', id: draftId, name }]);
      return item;
    });
  }

  async updateSkillFromSheet(id: string, body: unknown, viewer: NonNullable<CatalogViewer>, actor: OperationActor) {
    return this.prisma.$transaction(tx => patchSkillSheetMetadata(tx, viewer, actor, id, body));
  }

  async updateCatalogItem(segment: string, id: string, body: unknown, actor?: OperationActor): Promise<Record<string, unknown>> {
    const spec = catalogResource(segment);
    if (spec.kind === 'skill') await this.validateExecutableSkill({ ...(await readAsset(this.prisma, spec.kind, id)), ...(this.catalogBody(body, id) as Record<string, unknown>) });
    const item = await this.prisma.$transaction((tx) =>
      updateAsset(tx, spec.kind, id, this.catalogBody(body, id)),
    );
    await this.logCatalogChange(actor, spec.kind, 'update', item);
    return spec.kind === 'agent' ? this.withLinkedSkills(item) : item;
  }

  async deleteCatalogItem(segment: string, id: string, actor?: OperationActor): Promise<{ ok: true }> {
    const spec = catalogResource(segment);
    const current = await readAsset(this.prisma, spec.kind, id);
    if (spec.kind === 'skill') {
      await this.deleteCatalogSkill(id);
      await this.logCatalogChange(actor, spec.kind, 'delete', current ?? { id });
      return { ok: true };
    }
    const removed = await deleteAsset(this.prisma, spec.kind, id);
    if (!removed) throw new NotFoundException('catalog_not_found');
    await this.logCatalogChange(actor, spec.kind, 'delete', current ?? { id });
    return { ok: true };
  }

  private async logCatalogChange(
    actor: OperationActor | undefined,
    kind: AssetKind,
    action: 'create' | 'update' | 'delete',
    item: Record<string, unknown>,
  ) {
    if (kind !== 'skill' && kind !== 'agent' && kind !== 'tool') return;
    const id = String(item.id ?? '');
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;
    await appendOperationLogs(this.prisma, actor, kind, [{ action, id, name }]);
  }

  /** 地址里的 id 为准。新建没带 id 时由服务端生成。 */
  private catalogBody(body: unknown, urlId?: string): unknown {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
    const record = body as Record<string, unknown>;
    const bodyId = typeof record.id === 'string' ? record.id.trim() : '';
    if (urlId) {
      if (bodyId && bodyId !== urlId) throw new BadRequestException('catalog_id_mismatch');
      return { ...record, id: urlId };
    }
    return { ...record, id: bodyId || randomUUID() };
  }

  private async deleteCatalogSkill(id: string): Promise<void> {
    const current = await readAsset(this.prisma, 'skill', id);
    if (!current) throw new NotFoundException('catalog_not_found');
    if (current.published === true || (await hasPendingApproval(this.prisma, 'skill', [id]))) {
      throw new ConflictException('仅可删除已下架且无待处理审批的 Skill，请刷新后重试');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.agentSkill.deleteMany({ where: { skillId: id } });
      const removed = await deleteAsset(tx, 'skill', id);
      if (!removed) throw new NotFoundException('catalog_not_found');
    });
  }

  /** Agent 详情附上已存在的 Skill 名称，列表本身不带。 */
  private async withLinkedSkills(agent: Record<string, unknown>): Promise<Record<string, unknown>> {
    const ids = Array.isArray(agent.skillIds) ? agent.skillIds.map((id) => String(id)) : [];
    if (!ids.length) return { ...agent, linkedSkills: [] };
    const rows = await this.prisma.skill.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    const names = new Map(rows.map((row) => [row.id, row.name]));
    return {
      ...agent,
      linkedSkills: ids.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id) })),
    };
  }

  /** userId 为空表示游客：只返回聚合计数，不带个人投票/收藏态 */
  async getMarketEngagement(workspaceId: string, userId: string) {
    const [metrics, votes, favorites] = await Promise.all([
      this.prisma.marketEngagement.findMany(),
      userId ? this.prisma.marketUserVote.findMany({ where: { userId } }) : Promise.resolve([]),
      userId
        ? this.prisma.marketFavorite.findMany({ where: { memberId: userId }, select: { contentId: true } })
        : Promise.resolve([]),
    ]);
    return {
      byId: Object.fromEntries(metrics.map((row) => [row.contentId, this.toEngagement(row)])),
      userVotes: Object.fromEntries(
        votes.map((row) => [row.contentId, row.vote === 'like' || row.vote === 'dislike' ? row.vote : null]),
      ),
      favorites: Object.fromEntries(favorites.map((row) => [row.contentId, true])),
    };
  }

  async mutateMarketEngagement(
    workspaceId: string,
    contentId: string,
    input: {
      action: MarketEngagementEventAction;
      userId: string;
      active?: boolean;
      eventId: string;
      visitorId?: string;
      assetType?: string;
      success?: boolean;
      durationMs?: number;
      inputTokens?: number;
      outputTokens?: number;
      errorCode?: string;
      /** detail_direct 必须带：打开的分享链接上的编号 */
      shareCode?: string;
      /** 收藏 / 取消收藏必须带：收藏表是「谁收藏了什么」的唯一来源 */
      favorite?: FavoriteSnapshot;
    },
  ) {
    const eventId = optionalTrimmedString(
      input.eventId,
      'invalid_market_engagement_event_id',
    );
    if (!MARKET_ENGAGEMENT_EVENT_ID_RE.test(eventId)) {
      throw new BadRequestException('invalid_market_engagement_event_id');
    }

    const requestedAction = String(input.action ?? '').trim().toLowerCase() as MarketEngagementEventAction;
    if (!MARKET_ENGAGEMENT_EVENT_ACTIONS.has(requestedAction)) {
      throw new BadRequestException('invalid_market_engagement_action');
    }
    // 编号无效（没带、伪造、属于别的资产）就是一次普通浏览，不算分享进入。
    const openedShareCode =
      requestedAction === 'detail_direct' ? await this.existingShareCode(contentId, input.shareCode) : null;
    const action: MarketEngagementEventAction =
      requestedAction === 'detail_direct' && !openedShareCode ? 'detail' : requestedAction;
    if (input.active !== undefined && typeof input.active !== 'boolean') {
      throw new BadRequestException('invalid_market_engagement_active');
    }
    const requestedAssetType =
      optionalTrimmedString(input.assetType, 'invalid_market_engagement_asset_type').toLowerCase() ||
      'unknown';
    if (!['unknown', 'tool', 'skill', 'agent', 'office-scene', 'case'].includes(requestedAssetType)) {
      throw new BadRequestException('invalid_market_engagement_asset_type');
    }
    const factNumber = (value: number | undefined, field: string): number | null => {
      if (value === undefined || value === null) return null;
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new BadRequestException(`invalid_market_engagement_${field}`);
      }
      return value;
    };
    const durationMs = factNumber(input.durationMs, 'duration_ms');
    const inputTokens = factNumber(input.inputTokens, 'input_tokens');
    const outputTokens = factNumber(input.outputTokens, 'output_tokens');
    const errorCode =
      optionalTrimmedString(input.errorCode, 'invalid_market_engagement_error_code').slice(0, 200) ||
      null;

    // 游客（userId 为空）只允许曝光/详情/浏览/跳转等纯计数，控制器已拦截其余动作。
    const userId = optionalTrimmedString(input.userId, 'invalid_market_engagement_user_id');
    const guestVisitorId = optionalTrimmedString(
      input.visitorId,
      'invalid_guest_visitor_id',
    ).toLowerCase();
    if (!userId && !UUID_V4_RE.test(guestVisitorId)) {
      throw new BadRequestException('invalid_guest_visitor_id');
    }

    await this.assertKnownMarketEngagementContent(workspaceId, contentId);
    // 页面可能是下架前打开的，分享和分享进入以服务端的上架状态为准。
    if ((action === 'share' || action === 'detail_direct') && !(await this.isShareableAssetListed(contentId))) {
      throw new NotFoundException('market_engagement_content_not_found');
    }

    const occurredAt = new Date();
    const dateKey = portalAnalyticsDateKey(occurredAt);
    const visitorHash = userId
      ? this.accountVisitorHash(workspaceId, userId)
      : createHash('sha256')
          .update(`${workspaceId}:market-engagement:guest:${guestVisitorId}`)
          .digest('hex');
    const visitorType = userId ? 'user' : 'guest';
    const shareCode = action === 'share' ? this.computeShareCode(contentId, visitorHash) : openedShareCode;

    return this.serializeMarketEngagementWrite(async () => {
      const result = await this.prisma.$transaction(async (tx) => {
      let behaviorAction: MarketEngagementEventAction | null = null;
      let metric = await tx.marketEngagement.findUnique({
        where: { contentId },
      });
      let vote = userId
        ? (await tx.marketUserVote.findUnique({ where: { userId_contentId: { userId, contentId } } }))?.vote ?? null
        : null;
      let favorited = userId ? (await tx.marketFavorite.count({ where: { memberId: userId, contentId } })) > 0 : false;

      const requestEventRowId = randomUUID();
      const requestAction = `request:${action}`;
      const rateWindowStart = new Date(occurredAt.getTime() - MARKET_ENGAGEMENT_RATE_WINDOW_MS);
      // 写入已按进程排队；上限先计数再插入，多实例并发时最多多记几条。
      // eventId 唯一键保证重试幂等（skipDuplicates = ON CONFLICT DO NOTHING）；旧事实没有 eventId，列保持 nullable。
      // 收藏不受统计限流：限流会让这次收藏连同收藏表一起丢掉；计数只随真实状态变化，刷不上去。
      // 浏览与其他行为分桶：浏览只按「访客 + 内容」每分钟限流，不受访客总量上限影响，
      // 否则访客点了别的东西，浏览就会被静默丢弃（曾让案例洞察浏览数偏低）。
      const isViewAction = MARKET_ENGAGEMENT_VIEW_ACTIONS.includes(action);
      const overLimit = !input.favorite && visitorHash !== null && (isViewAction
        ? await tx.marketEngagementEvent.count({
          where: {
            visitorHash,
            contentId,
            action: { in: MARKET_ENGAGEMENT_VIEW_EVENT_ACTIONS },
            occurredAt: { gte: rateWindowStart },
          },
        }) >= MARKET_ENGAGEMENT_VIEW_RATE_LIMIT
        : await tx.marketEngagementEvent.count({
          where: { visitorHash, action: { notIn: MARKET_ENGAGEMENT_VIEW_EVENT_ACTIONS }, occurredAt: { gte: rateWindowStart } },
        }) >= MARKET_ENGAGEMENT_VISITOR_RATE_LIMIT ||
        await tx.marketEngagementEvent.count({
          where: { dateKey, visitorHash, action: { notIn: MARKET_ENGAGEMENT_VIEW_EVENT_ACTIONS } },
        }) >= MARKET_ENGAGEMENT_DAILY_VISITOR_LIMIT
      );
      const accepted = overLimit ? 0 : (await tx.marketEngagementEvent.createMany({
        data: [{
          id: requestEventRowId,
          eventId,
          contentId,
          action: requestAction,
          dateKey,
          visitorHash,
          occurredAt,
          visitorType,
          success: input.success ?? null,
          durationMs,
          inputTokens,
          outputTokens,
          errorCode,
          shareCode,
          assetType: requestedAssetType,
        }],
        skipDuplicates: true,
      })).count;

      if (accepted === 0) {
        return this.marketEngagementStateFromRows(contentId, metric, { vote, favorited });
      }

      if (!metric) {
        // call 和 share 只留在事件表，不新建卡片累计行。
        if (action !== 'call' && action !== 'share') {
          metric = await tx.marketEngagement.upsert({
            where: { contentId },
            create: { contentId },
            update: {},
          });
        }
      }

      if (action === 'detail' || action === 'detail_direct' || action === 'view' || action === 'use' || action === 'redirect' || action === 'download') {
        const field =
          action === 'detail' || action === 'detail_direct' || action === 'view'
            ? 'views'
            : action === 'use' || action === 'redirect'
              ? 'uses'
              : 'downloads';
        // call / share 不建累计行。这里兜住缺失的累计记录，避免把计数写飞。
        if (!metric) {
          throw new BadRequestException('market_engagement_metric_unavailable');
        }
        metric = await tx.marketEngagement.update({
          where: { contentId },
          data: { [field]: { increment: 1 } },
        });
        behaviorAction = action;
      } else if (action === 'favorite' || action === 'unfavorite' || action === 'favorite_cancel') {
        if (!metric) throw new BadRequestException('market_engagement_metric_unavailable');
        if (!input.favorite) throw new BadRequestException('market_favorite_snapshot_required');
        const explicitCancel = action === 'unfavorite' || action === 'favorite_cancel';
        const previous = favorited;
        await writeFavoriteRow(tx, userId, contentId, input.favorite, explicitCancel ? false : input.active ?? !previous);
        favorited = (await tx.marketFavorite.count({ where: { memberId: userId, contentId } })) > 0;
        if (favorited !== previous) {
          metric = await tx.marketEngagement.update({
            where: { contentId },
            data: { favorites: { increment: favorited ? 1 : -1 } },
          });
          behaviorAction = favorited ? 'favorite' : explicitCancel ? 'favorite_cancel' : null;
        } else if (explicitCancel) {
          behaviorAction = 'favorite_cancel';
        }
        await evictOldFavorites(tx, userId, { dateKey, visitorHash, visitorType, occurredAt });
      } else if (
        action === 'like' ||
        action === 'unlike' ||
        action === 'dislike' ||
        action === 'undislike' ||
        action === 'like_cancel' ||
        action === 'dislike_cancel'
      ) {
        if (!metric) throw new BadRequestException('market_engagement_metric_unavailable');
        const explicitCancel =
          action === 'unlike' || action === 'undislike' || action === 'like_cancel' || action === 'dislike_cancel';
        const requestedVote = action === 'dislike' || action === 'undislike' || action === 'dislike_cancel'
          ? 'dislike'
          : 'like';
        const previousVote = vote === 'like' || vote === 'dislike' ? vote : null;
        const nextVote = explicitCancel
          ? previousVote === requestedVote
            ? null
            : previousVote
          : previousVote === requestedVote
            ? null
            : requestedVote;
        const likeDelta = (nextVote === 'like' ? 1 : 0) - (previousVote === 'like' ? 1 : 0);
        const dislikeDelta =
          (nextVote === 'dislike' ? 1 : 0) - (previousVote === 'dislike' ? 1 : 0);
        if (likeDelta || dislikeDelta) {
          metric = await tx.marketEngagement.update({
            where: { contentId },
            data: {
              likes: { increment: likeDelta },
              dislikes: { increment: dislikeDelta },
            },
          });
          if (nextVote === requestedVote) behaviorAction = requestedVote;
          else if (explicitCancel) {
            behaviorAction = requestedVote === 'like' ? 'like_cancel' : 'dislike_cancel';
          }
        } else if (explicitCancel) {
          behaviorAction = requestedVote === 'like' ? 'like_cancel' : 'dislike_cancel';
        }
        await tx.marketUserVote.upsert({
          where: { userId_contentId: { userId, contentId } },
          create: { userId, contentId, vote: nextVote },
          update: { vote: nextVote },
        });
        vote = nextVote;
      } else if (action === 'call' || action === 'share') {
        behaviorAction = action;
      }

      if (behaviorAction) {
        await tx.marketEngagementEvent.updateMany({
          where: { eventId },
          data: { action: behaviorAction },
        });
      }

      return this.marketEngagementStateFromRows(contentId, metric, { vote, favorited });
      }, {
        maxWait: 15_000,
        timeout: 15_000,
      });

      return result;
    });
  }

  private serializeMarketEngagementWrite<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.marketEngagementWriteTail.then(operation, operation);
    this.marketEngagementWriteTail = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  private accountVisitorHash(workspaceId: string, userId: string): string {
    // Keep the same stable, non-reversible namespace as portal page-view UVs so
    // dashboard user metrics can join page, login, and market-event facts.
    return createHash('sha256')
      .update(`mss-claw:portal-uv:v1:${workspaceId}:account:${userId}`)
      .digest('hex');
  }

  private async assertKnownMarketEngagementContent(workspaceId: string, contentId: string) {
    const knownIds = await this.knownMarketEngagementContentIds(workspaceId);
    if (!knownIds.has(contentId)) {
      throw new NotFoundException('market_engagement_content_not_found');
    }
  }

  /**
   * 这个账号分享这个资产用的编号。同一账号分享同一资产始终是同一个编号，
   * 所以链接不会越点越多。这里只计算不写库，点分享时的 share 事件才让编号生效。
   */
  async getMarketShareCode(workspaceId: string, contentId: string, userId: string) {
    await this.assertKnownMarketEngagementContent(workspaceId, contentId);
    return { shareCode: this.computeShareCode(contentId, this.accountVisitorHash(workspaceId, userId)) };
  }

  private computeShareCode(contentId: string, visitorHash: string): string {
    return createHash('sha256').update(`mss-claw:share-link:v1:${contentId}:${visitorHash}`).digest('hex').slice(0, 16);
  }

  private async isShareableAssetListed(contentId: string): Promise<boolean> {
    const where = { id: contentId, published: true };
    const counts = await Promise.all([
      this.prisma.tool.count({ where }),
      this.prisma.skill.count({ where }),
      this.prisma.agent.count({ where }),
      this.prisma.caseInsightArticle.count({ where: { id: contentId, status: 'published', deletedAt: null } }),
    ]);
    return counts.some((count) => count > 0);
  }

  private async existingShareCode(contentId: string, raw: unknown): Promise<string | null> {
    const code = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!MARKET_SHARE_CODE_RE.test(code)) return null;
    const shared = await this.prisma.marketEngagementEvent.findFirst({
      where: { shareCode: code, contentId, action: 'share' },
      select: { id: true },
    });
    return shared ? code : null;
  }

  /** 迁移脚本导入旧互动计数时也用它过滤已不存在的内容 */
  async knownMarketEngagementContentIds(_workspaceId: string): Promise<Set<string>> {
    const workspace = await findWorkspace(this.prisma);
    if (!workspace) throw new NotFoundException('market_engagement_workspace_not_found');

    const assetKinds: AssetKind[] = ['tool', 'skill', 'agent', 'automation', 'kbDoc'];
    const [portalItems, scenes, resources, cases, ...assetIds] = await Promise.all([
      this.prisma.portalContent.findMany({ select: { id: true } }),
      this.prisma.officeScene.findMany({ select: { id: true } }),
      this.prisma.centerResource.findMany({ where: { kind: { in: ['workflow', 'knowledge'] } }, select: { id: true } }),
      // 案例只认用户看得到的：已发布且未删除
      this.prisma.caseInsightArticle.findMany({ where: { status: 'published', deletedAt: null }, select: { id: true } }),
      ...assetKinds.map((kind) => readAssetIds(this.prisma, kind)),
    ]);
    const knownIds = new Set(MARKET_ENGAGEMENT_STATIC_CONTENT_IDS);
    assetIds.flat().forEach((id) => knownIds.add(id));
    portalItems.forEach((item) => knownIds.add(item.id));
    resources.forEach((item) => knownIds.add(item.id));
    cases.forEach((item) => knownIds.add(item.id));
    scenes.forEach((scene) => knownIds.add(`office-scene-${scene.id}`));
    return knownIds;
  }

  private marketEngagementStateFromRows(
    contentId: string,
    metric: {
      contentId: string;
      views: number;
      uses: number;
      likes: number;
      dislikes: number;
      downloads: number;
      favorites: number;
      updatedAt: Date;
    } | null,
    state: { vote: string | null; favorited: boolean },
  ) {
    const row = metric ?? {
      contentId,
      views: 0,
      uses: 0,
      likes: 0,
      dislikes: 0,
      downloads: 0,
      favorites: 0,
      updatedAt: new Date(0),
    };
    return {
      engagement: this.toEngagement(row),
      userVote:
        state.vote === 'like' || state.vote === 'dislike'
          ? state.vote
          : null,
      favorited: state.favorited,
    };
  }

  private toEngagement(row: {
    contentId: string;
    views: number;
    uses: number;
    likes: number;
    dislikes: number;
    downloads: number;
    favorites: number;
    updatedAt: Date;
  }) {
    return {
      id: row.contentId,
      views: row.views,
      uses: row.uses,
      likes: row.likes,
      dislikes: row.dislikes,
      downloads: row.downloads,
      favorites: row.favorites,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private enrichMarketplaceMetadata(
    payload: MarketplacePayload,
  ): {
    payload: MarketplacePayload;
    changed: boolean;
  } {
    let changed =
      !Array.isArray(payload.agents) ||
      !Array.isArray(payload.skills) ||
      !Array.isArray(payload.tools) ||
      !Array.isArray(payload.automations) ||
      !Array.isArray(payload.kbDocs);
    const enrich = (
      source: unknown[] | undefined,
      scenarioById: Record<string, string>,
      includeFeatured: boolean,
    ) =>
      Array.isArray(source)
        ? source.map((raw) => {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
            const item = raw as Record<string, unknown>;
            const id = typeof item.id === 'string' ? item.id : '';
            const scenarioId = scenarioById[id];
            let next = item;
            if (!item.businessScenarioId && scenarioId) {
              next = { ...next, businessScenarioId: scenarioId };
              changed = true;
            }
            if (includeFeatured && typeof item.featuredInMssMarket !== 'boolean') {
              // 兼容旧字段的显式选择：历史数据若已设为 false，不能在读取时被反弹成精选。
              const legacyFeatured =
                typeof item.featuredInDoTask === 'boolean' ? item.featuredInDoTask : true;
              next = { ...next, featuredInMssMarket: legacyFeatured };
              changed = true;
            }
            return next;
          })
        : [];

    const agents = enrich(payload.agents, MARKET_AGENT_BUSINESS_SCENARIO, false);
    const skills = enrich(payload.skills, MARKET_SKILL_BUSINESS_SCENARIO, true);
    const dedupedTools = dedupeMarketplaceTools(payload.tools);
    const tools = dedupedTools.tools;
    if (dedupedTools.changed) changed = true;
    return {
      payload: {
        ...payload,
        agents,
        skills,
        tools,
        automations: Array.isArray(payload.automations) ? payload.automations : [],
        kbDocs: Array.isArray(payload.kbDocs) ? payload.kbDocs : [],
      },
      changed,
    };
  }

  async getPortalContent(_workspaceId: string): Promise<PortalContentPayload | null> {
    return readPortalContent(this.prisma);
  }

  async putPortalContent(_workspaceId: string, payload: PortalContentPayload) {
    return writePortalContent(this.prisma, payload);
  }

  /** 只提交一条门户内容，按当前库合并后再整表落库。 */
  async savePortalContentItem(raw: unknown, removingId?: string) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const current = await readPortalContent(this.prisma);
      const items = Array.isArray(current?.items) ? current.items : [];
      const revision = current?.revision ?? 0;
      const next = removingId
        ? items.filter((item) => String((item as { id?: unknown }).id) !== removingId)
        : mergePortalItem(items, raw);
      try {
        return await writePortalContent(this.prisma, { items: next, expectedRevision: revision });
      } catch (error) {
        if (attempt === 0 && error instanceof ConflictException) continue;
        throw error;
      }
    }
    throw new ConflictException('portal_content_conflict');
  }
}

function mergePortalItem(items: unknown[], raw: unknown): unknown[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException('portal_content_required');
  }
  const record = raw as { id?: unknown };
  const id = String(record.id ?? '').trim();
  if (!id) throw new BadRequestException('portal_content_id_required');
  const next = { ...record, id };
  const index = items.findIndex((item) => String((item as { id?: unknown }).id) === id);
  if (index < 0) return [next, ...items];
  return items.map((item, itemIndex) => (itemIndex === index ? next : item));
}
