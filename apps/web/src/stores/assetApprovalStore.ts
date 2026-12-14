/**
 * [INPUT]: 读取资产目录、当前成员和服务端审批文档。
 * [OUTPUT]: 提供审批历史、提报、审批流转和关注状态。
 * [POS]: 审批写入成功后打开详情。换版时归档执行包与运行方式。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { create } from 'zustand';
import type {
  AssetApprovalKind,
  AssetApprovalReason,
  AssetApprovalRequest,
} from '@/domain/assetApproval';
import { approvalActionTitle } from '@/domain/assetApproval';
import { resolveSkillContentUpdatedAt } from '@/domain/contentBadges';
import { getCurrentUserId, getCurrentUserName } from '@/domain/currentUser';
import { useMarketplaceStore } from '@/stores/marketplaceStore';
import { usePortalContentStore } from '@/stores/portalContentStore';
import { useInboxStore } from '@/stores/inboxStore';
import {
  canUsePlatformDocsApi,
  fetchPlatformDoc,
  scheduleSavePlatformDoc,
} from '@/api/platformDocsApi';

export type AssetApprovalRecord = AssetApprovalRequest & {
  id: string;
  status: 'pending' | 'approved' | 'cancelled' | 'rejected';
  updatedAt: number;
  decidedAt?: number;
  rejectNote?: string;
};

export type ApprovalWatchItem = {
  kind: AssetApprovalKind;
  assetId: string;
  assetName: string;
};

type ApprovalsDoc = {
  items?: AssetApprovalRecord[];
  watchedByUserId?: Record<string, ApprovalWatchItem[]>;
};

interface AssetApprovalState {
  current: AssetApprovalRequest | null;
  /** 当前弹窗对应的 history id（便于驳回/推进时对齐） */
  currentRecordId: string | null;
  history: AssetApprovalRecord[];
  watched: ApprovalWatchItem[];
  hydrate: () => void;
  openApproval: (input: Omit<AssetApprovalRequest, 'stepIndex' | 'createdAt' | 'submitterName'> & {
    submitterName?: string;
    reasons?: AssetApprovalReason[];
    note?: string;
    targetVersion?: string;
    packageName?: string;
    packageBlobId?: string;
    packageUrl?: string;
    packageSize?: number;
    unpublishMode?: AssetApprovalRequest['unpublishMode'];
    unpublishVersions?: string[];
  }, confirmRecordId?: string) => void | Promise<void>;
  /** 从历史恢复待办到弹窗 */
  resumePending: (recordId: string) => void;
  advance: () => void;
  /** 驳回：不强制意见 */
  reject: (note?: string) => void;
  /** 撤回本人未办结单 */
  withdraw: (recordId: string) => void;
  toggleWatch: (item: ApprovalWatchItem) => void;
  isWatched: (assetId: string, kind: AssetApprovalKind) => boolean;
  close: () => void;
}

function userBucket() {
  const userId = getCurrentUserId();
  if (!userId) throw new Error('asset_approval_requires_authenticated_user');
  return userId;
}

function persistDoc(items: AssetApprovalRecord[], watchedByUserId: Record<string, ApprovalWatchItem[]>, delay?: number) {
  if (!canUsePlatformDocsApi()) return Promise.resolve();
  return scheduleSavePlatformDoc('asset-approvals', {
    items: items.slice(0, 200),
    watchedByUserId,
  } satisfies ApprovalsDoc, delay);
}

function persistFromState(
  items: AssetApprovalRecord[],
  watched: ApprovalWatchItem[],
  prevWatchedMap?: Record<string, ApprovalWatchItem[]>,
  delay?: number,
) {
  const map = { ...(prevWatchedMap ?? {}) };
  map[userBucket()] = watched.slice(0, 80);
  return persistDoc(items, map, delay);
}

async function applyApproval(kind: AssetApprovalKind, assetId: string, req: AssetApprovalRequest) {
  const reasons = req.reasons?.length ? req.reasons : (['publish_executable'] as AssetApprovalReason[]);
  const market = useMarketplaceStore.getState();
  const wantUnpublish = reasons.includes('unpublish_skill');
  const wantUpdate = reasons.includes('update_version');
  const wantPublish = reasons.includes('publish_executable') || (!wantUnpublish && !wantUpdate && reasons.length === 0);
  const wantPublic = reasons.includes('visibility_public');
  const stamp = new Date().toISOString().slice(0, 10);
  const actor = req.submitterName || '系统';

  if (kind === 'agent') {
    const agent = market.agents.find((a) => a.id === assetId);
    if (agent) {
      await market.saveAgentNow({
        ...agent,
        ...(wantUnpublish ? { published: false } : {}),
        ...(wantPublish ? { published: true } : {}),
        ...(wantPublic ? { visibility: 'public' as const } : {}),
      });
    }
  } else if (kind === 'skill') {
    const skill = market.skills.find((s) => s.id === assetId);
    if (skill) {
      if (wantUnpublish) {
        const retireVersions = new Set(req.unpublishVersions ?? []);
        const nextVersions = (skill.versions ?? []).map((version) =>
          req.unpublishMode === 'versions' && retireVersions.has(version.version)
            ? { ...version, status: 'retired' as const }
            : version,
        );
        const unpublishAll = req.unpublishMode !== 'versions';
        market.upsertSkill({
          ...skill,
          published: unpublishAll ? false : skill.published,
          featuredInDoTask: unpublishAll ? false : skill.featuredInDoTask,
          featuredInMssMarket: unpublishAll ? false : skill.featuredInMssMarket,
          versions: nextVersions,
          updatedAt: stamp,
          updatedBy: actor,
        });
      } else {
        const nextVersion = req.targetVersion || skill.version;
        const versions = (skill.versions ?? []).map(row => ({ ...row }));
        /** 申请单里带的新包；没有就沿用当前包（例如仅改版本号说明） */
        const nextPackage =
          req.packageBlobId && req.packageUrl
            ? {
                id: req.packageBlobId,
                url: req.packageUrl,
                name: req.packageName || `${skill.id}-${nextVersion}.zip`,
                size: req.packageSize ?? 0,
                uploadedAt: new Date().toISOString(),
              }
            : undefined;

        if (wantUpdate && nextVersion) {
          /**
           * 存量 Skill 的 versions 是空的，直接换版会让旧包彻底消失。
           * 换版前先给当前线上版本补一行，把它的包一并归档，历史才完整。
           */
          if (skill.version && skill.version !== nextVersion && !versions.some((v) => v.version === skill.version)) {
            versions.unshift({
              version: skill.version,
              executionMode: skill.executionMode,
              notes: '更新前的线上版本',
              publishedAt: skill.updatedAt || skill.createdAt,
              status: 'active',
              packageBlob: skill.packageBlob,
            });
          }
          const exists = versions.some((v) => v.version === nextVersion);
          // 换版前先把当前线上包归档到它所属的那一行，历史版本才下载得到当时的 zip
          const outgoing = versions.find((v) => v.status === 'active' && v.version !== nextVersion);
          if (outgoing) outgoing.executionMode ??= skill.executionMode;
          if (outgoing && !outgoing.packageBlob && skill.packageBlob) {
            outgoing.packageBlob = skill.packageBlob;
          }
          if (!exists) {
            // 旧的生效版本一律停用，避免同时存在多个 active
            versions.forEach((v) => {
              if (v.status === 'active') v.status = 'retired';
            });
            versions.unshift({
              version: nextVersion,
              executionMode: skill.executionMode,
              notes: req.note,
              publishedAt: stamp,
              status: 'active',
              packageBlob: nextPackage ?? skill.packageBlob,
            });
          } else {
            versions.forEach((v) => {
              if (v.version === nextVersion) {
                v.status = 'active';
                v.executionMode = skill.executionMode;
                v.notes = req.note || v.notes;
                v.publishedAt = stamp;
                v.packageBlob = nextPackage ?? v.packageBlob ?? skill.packageBlob;
              } else if (v.status === 'active') {
                if (!v.packageBlob && skill.packageBlob) v.packageBlob = skill.packageBlob;
                v.status = 'retired';
              }
            });
          }
        }
        const nextContentUpdatedAt =
          wantUpdate && nextPackage
            ? resolveSkillContentUpdatedAt(
                skill,
                { packageBlob: nextPackage, caseAttachments: skill.caseAttachments },
                stamp,
              )
            : skill.contentUpdatedAt;
        market.upsertSkill({
          ...skill,
          // Skill 发布终审通过只更新 published；callable/精选沿用提交时保存的值。
          published: wantPublish || wantUpdate ? true : skill.published,
          ...(wantPublic ? { visibility: 'public' as const } : {}),
          ...(wantUpdate && req.targetVersion ? { version: req.targetVersion } : {}),
          ...(wantUpdate ? { versions } : {}),
          // 终审通过才把新包写成当前包——此前只改版本号，包始终是旧的
          ...(wantUpdate && nextPackage ? { packageBlob: nextPackage } : {}),
          ...(nextContentUpdatedAt ? { contentUpdatedAt: nextContentUpdatedAt } : {}),
          updatedAt: stamp,
          updatedBy: actor,
        });
      }
    }
  } else if (kind === 'tool') {
    const tool = market.tools.find((t) => t.id === assetId);
    if (tool) {
      market.upsertTool({
        ...tool,
        ...(wantUnpublish ? { published: false } : {}),
        ...(wantPublish ? { published: true } : {}),
        ...(wantPublic ? { visibility: 'public' as const } : {}),
      });
    }
  } else if (kind === 'kb') {
    const doc = market.kbDocs.find((d) => d.id === assetId);
    if (doc) market.upsertKbDoc({ ...doc, indexed: true });
  } else if (kind === 'automation') {
    const auto = market.automations.find((a) => a.id === assetId);
    if (auto) market.upsertAutomation({ ...auto, enabled: true });
  } else if (kind === 'portal') {
    const portal = usePortalContentStore.getState();
    const item = portal.items.find((i) => i.id === assetId);
    if (item) {
      portal.upsertItem({
        ...item,
        ...(wantPublish ? { published: true } : {}),
        ...(wantPublic ? { visibility: 'public' as const } : {}),
      });
    }
  }
}

function newId() {
  return `apr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

let lastWatchedMap: Record<string, ApprovalWatchItem[]> = {};

export const useAssetApprovalStore = create<AssetApprovalState>((set, get) => ({
  current: null,
  currentRecordId: null,
  history: [],
  watched: [],

  hydrate: () => {
    void (async () => {
      if (!getCurrentUserId() || !canUsePlatformDocsApi()) {
        set({ history: [], watched: [] });
        return;
      }
      try {
        const remote = await fetchPlatformDoc<ApprovalsDoc>('asset-approvals',
        );
        const items = Array.isArray(remote?.items) ? remote.items : [];
        lastWatchedMap =
          remote?.watchedByUserId && typeof remote.watchedByUserId === 'object'
            ? remote.watchedByUserId
            : {};
        const watched = lastWatchedMap[userBucket()] ?? [];
        set({ history: items.slice(0, 200), watched });
      } catch {
        set({ history: [], watched: [] });
      }
    })();
  },

  openApproval: (input, confirmRecordId) => {
    const submitterUserId = userBucket();
    const now = Date.now();
    const req: AssetApprovalRequest = {
      kind: input.kind,
      assetId: input.assetId,
      assetName: input.assetName,
      submitterName: input.submitterName || getCurrentUserName() || '未知用户',
      submitterUserId,
      stepIndex: 1,
      createdAt: now,
      reasons: input.reasons?.length ? input.reasons : ['publish_executable'],
      note: input.note?.trim() || undefined,
      targetVersion: input.targetVersion?.trim() || undefined,
      packageName: input.packageName?.trim() || undefined,
      // 这三项此前被漏掉，导致终审时拿不到新包，更新申请通过后 Skill 数据不变
      packageBlobId: input.packageBlobId || undefined,
      packageUrl: input.packageUrl || undefined,
      packageSize: input.packageSize,
      unpublishMode: input.unpublishMode,
      unpublishVersions: input.unpublishVersions,
    };
    const recordId = confirmRecordId ?? newId();
    const record: AssetApprovalRecord = {
      ...req,
      id: recordId,
      status: 'pending',
      updatedAt: now,
    };
    if (confirmRecordId) {
      if (!canUsePlatformDocsApi()) throw new Error('审批服务未连接');
      const existing = get().history.find((item) =>
        item.status === 'pending' && item.kind === req.kind && item.assetId === req.assetId &&
        item.submitterUserId === submitterUserId &&
        req.reasons?.every((reason) => item.reasons?.includes(reason)),
      );
      const pending = existing ?? record;
      const history = [pending, ...get().history.filter((item) => item.id !== pending.id)];
      // 同一页面的审批写入共享防抖队列，后续快照也要包含这次提报。
      set({ history });
      return persistFromState(history, get().watched, lastWatchedMap, 0).then(
        () => {
          set((state) => ({ history: state.history.slice(0, 200) }));
          get().resumePending(pending.id);
        },
        (error: unknown) => {
          if (!existing) set((state) => ({ history: state.history.filter((item) => item.id !== pending.id) }));
          throw error;
        },
      );
    }
    const history = [record, ...get().history].slice(0, 200);
    persistFromState(history, get().watched, lastWatchedMap);
    set({ current: req, currentRecordId: recordId, history });
  },

  resumePending: (recordId) => {
    const rec = get().history.find((h) => h.id === recordId && h.status === 'pending');
    if (!rec) return;
    const { id: _id, status: _s, updatedAt: _u, decidedAt: _d, rejectNote: _r, ...req } = rec;
    set({ current: req, currentRecordId: rec.id });
  },

  advance: async () => {
    const cur = get().current;
    const recordId = get().currentRecordId;
    if (!cur) return;
    const next = cur.stepIndex + 1;
    if (next >= 3) {
      try {
        await applyApproval(cur.kind, cur.assetId, cur);
      } catch (error) {
        useMarketplaceStore.getState().showToast(`审批未生效：${error instanceof Error ? error.message : '保存失败'}，请重试`);
        return;
      }
      const now = Date.now();
      const history = get().history.map((h) =>
        (recordId ? h.id === recordId : h.assetId === cur.assetId && h.status === 'pending')
          ? { ...h, stepIndex: 3, status: 'approved' as const, updatedAt: now, decidedAt: now }
          : h,
      );
      persistFromState(history, get().watched, lastWatchedMap);
      const reasons = cur.reasons ?? [];
      const doneMsg = reasons.includes('unpublish_skill')
        ? `「${cur.assetName}」已通过下架审批，集市已隐藏`
        : reasons.includes('update_version')
          ? `「${cur.assetName}」更新已生效并同步集市`
          : `「${cur.assetName}」已通过上架审批`;
      useMarketplaceStore.getState().showToast(doneMsg);
      set({ current: null, currentRecordId: null, history });
      return;
    }
    const updated: AssetApprovalRequest = { ...cur, stepIndex: next };
    const history = get().history.map((h) =>
      (recordId ? h.id === recordId : h.assetId === cur.assetId && h.status === 'pending')
        ? { ...h, stepIndex: next, updatedAt: Date.now() }
        : h,
    );
    persistFromState(history, get().watched, lastWatchedMap);
    set({ current: updated, history });
  },

  reject: (note) => {
    const cur = get().current;
    const recordId = get().currentRecordId;
    if (!cur) return;
    const now = Date.now();
    const history = get().history.map((h) =>
      (recordId ? h.id === recordId : h.assetId === cur.assetId && h.status === 'pending')
        ? {
            ...h,
            status: 'rejected' as const,
            updatedAt: now,
            decidedAt: now,
            rejectNote: note?.trim() || undefined,
          }
        : h,
    );
    persistFromState(history, get().watched, lastWatchedMap);
    useMarketplaceStore
      .getState()
      .showToast(`「${cur.assetName}」审批已驳回，已通知提交人`);
    if (cur.submitterUserId) {
      useInboxStore.getState().pushMessage({
        kind: 'system',
        title: `${approvalActionTitle(cur.reasons)}已驳回`,
        body: `「${cur.assetName}」审批未通过。${note?.trim() ? `驳回意见：${note.trim()}` : '审批人未填写驳回意见。'}请修改后重新提交。`,
        toUserId: cur.submitterUserId,
        fromName: '审批中心',
      });
    }
    set({ current: null, currentRecordId: null, history });
  },

  withdraw: (recordId) => {
    const me = getCurrentUserName();
    const history = get().history.map((h) =>
      h.id === recordId && h.status === 'pending' && h.submitterName === me
        ? { ...h, status: 'cancelled' as const, updatedAt: Date.now() }
        : h,
    );
    persistFromState(history, get().watched, lastWatchedMap);
    const cur = get().current;
    const clear =
      get().currentRecordId === recordId ||
      (cur && history.some((h) => h.id === recordId && h.assetId === cur.assetId));
    set({
      history,
      ...(clear ? { current: null, currentRecordId: null } : {}),
    });
  },

  toggleWatch: (item) => {
    const exists = get().watched.some((w) => w.assetId === item.assetId && w.kind === item.kind);
    const watched = exists
      ? get().watched.filter((w) => !(w.assetId === item.assetId && w.kind === item.kind))
      : [{ ...item }, ...get().watched].slice(0, 80);
    lastWatchedMap = { ...lastWatchedMap, [userBucket()]: watched };
    persistFromState(get().history, watched, lastWatchedMap);
    set({ watched });
  },

  isWatched: (assetId, kind) =>
    get().watched.some((w) => w.assetId === assetId && w.kind === kind),

  close: () => {
    const cur = get().current;
    const recordId = get().currentRecordId;
    if (cur) {
      // 「稍后处理」仅关闭弹窗，不取消单据
      void cur;
      void recordId;
      set({ current: null, currentRecordId: null });
      return;
    }
    set({ current: null, currentRecordId: null });
  },
}));
