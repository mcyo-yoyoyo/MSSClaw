/**
 * [INPUT]: 读取资产目录、上传材料标签和工作区保存接口。
 * [OUTPUT]: 提供市场资产状态与带版本检查的 Skill 写入。
 * [POS]: 为管理页和市场视图同步目录与交互状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { create } from 'zustand';
import { backfillAgentSeedMetadata } from '@/domain/prototype/agents';
import type {
  PrototypeAgentSeed,
  PrototypeAutomation,
  PrototypeKbDocument,
  PrototypeSkillSeed,
  PrototypeToolSeed,
} from '@/domain/prototype/types';
import type { EfficiencyCategory } from '@/domain/prototype/types';
import { kbDocFromFile, readKbFileAsText } from '@/domain/kbUtils';
import { parseSkillUpload } from '@/domain/skillExport';
import { tagAgentMaterial } from '@/domain/agentMaterialTags';
import { parseAgentUpload } from '@/domain/agentExport';
import { parseKbDocument } from '@/api/kbClient';
import {
  deleteWorkspaceBlob,
  isPackageUploadContextCurrent,
  uploadWorkspacePackage,
} from '@/api/blobApi';
import { packageUploadSizeError } from '@/domain/packageUpload';
import { skillHubSearchTerms } from '@/domain/skillHubTags';
import { packageZipErrorMessage } from '@/domain/safeZip';
import { rebuildKbVectorIndex } from '@/api/kbClient';
import {
  loadMarketplace,
  loadTools,
  scheduleSaveMarketplace,
  scheduleSaveTools,
  type MarketplaceSaveResult,
  type ToolCatalogSnapshot,
} from '@/domain/persistence/storage';
import {
  CatalogConflictError,
  deleteCatalogItemApi,
  fetchCatalogItemApi,
  saveCatalogItemApi,
} from '@/api/persistenceApi';
import { DATA_FETCH_FAILED_MESSAGE, useDataFetchNotice } from '@/domain/dataFetchNotice';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import {
  matchesAssetOrgFilters,
  type AssetScopeFilter,
  type DeptFilter,
  type RegionFilter,
} from '@/domain/assetFilters';
import { getCurrentOrgAffiliation, getCurrentPlatformRole, getCurrentUserId, getCurrentUserName } from '@/domain/currentUser';
import {
  resolveAgentBusinessScenario,
} from '@/domain/agentBusinessScenarios';
import { resolveSkillBusinessScenario } from '@/domain/skillBusinessScenarios';
import type { BusinessScenarioId } from '@/domain/businessScenarios';

type CategoryFilter = EfficiencyCategory | 'all';
type BusinessFilter = BusinessScenarioId | 'all';

interface MarketplaceState {
  ready: boolean;
  loadError: string | null;
  agents: PrototypeAgentSeed[];
  skills: PrototypeSkillSeed[];
  tools: PrototypeToolSeed[];
  automations: PrototypeAutomation[];
  kbDocs: PrototypeKbDocument[];
  agentFilter: CategoryFilter;
  skillFilter: CategoryFilter;
  agentBusinessFilter: BusinessFilter;
  skillBusinessFilter: BusinessFilter;
  agentSearch: string;
  skillSearch: string;
  toolSearch: string;
  agentDeptFilter: DeptFilter;
  agentRegionFilter: RegionFilter;
  agentScopeFilter: AssetScopeFilter;
  skillDeptFilter: DeptFilter;
  skillRegionFilter: RegionFilter;
  skillScopeFilter: AssetScopeFilter;
  toolDeptFilter: DeptFilter;
  toolRegionFilter: RegionFilter;
  toolScopeFilter: AssetScopeFilter;
  toolEfficiencyFilter: CategoryFilter;
  kbFilter: string;
  kbSearch: string;
  kbDeptFilter: DeptFilter;
  kbRegionFilter: RegionFilter;
  kbEfficiencyFilter: CategoryFilter;
  toast: string | null;

  bootstrap: () => Promise<void>;
  persist: () => void;
  persistTools: () => void;
  upsertAgent: (agent: PrototypeAgentSeed, isNew?: boolean) => void;
  saveAgentNow: (agent: PrototypeAgentSeed) => Promise<void>;
  upsertSkill: (skill: PrototypeSkillSeed, isNew?: boolean) => void;
  upsertTool: (tool: PrototypeToolSeed, isNew?: boolean) => void;
  saveToolNow: (tool: PrototypeToolSeed, isNew?: boolean) => Promise<MarketplaceSaveResult>;
  saveSkillNow: (skill: PrototypeSkillSeed, isNew: boolean, expectedUpdatedAt?: string) => Promise<MarketplaceSaveResult>;
  deleteSkillNow: (id: string) => Promise<MarketplaceSaveResult>;
  deleteToolNow: (id: string) => Promise<MarketplaceSaveResult>;
  upsertAutomation: (automation: PrototypeAutomation, isNew?: boolean) => void;
  upsertKbDoc: (doc: PrototypeKbDocument, isNew?: boolean) => void;
  uploadKbFile: (file: File) => Promise<string | null>;
  importSkillFile: (file: File) => Promise<PrototypeSkillSeed[]>;
  importAgentFile: (file: File) => Promise<PrototypeAgentSeed[]>;
  syncKbIndex: () => void;
  getPublishedAgents: () => PrototypeAgentSeed[];
  getPublishedSkills: () => PrototypeSkillSeed[];
  getPublishedTools: () => PrototypeToolSeed[];
  setAgentFilter: (f: CategoryFilter) => void;
  setSkillFilter: (f: CategoryFilter) => void;
  setAgentBusinessFilter: (f: BusinessFilter) => void;
  setSkillBusinessFilter: (f: BusinessFilter) => void;
  setAgentSearch: (q: string) => void;
  setSkillSearch: (q: string) => void;
  setToolSearch: (q: string) => void;
  setAgentDeptFilter: (f: DeptFilter) => void;
  setAgentRegionFilter: (f: RegionFilter) => void;
  setAgentScopeFilter: (f: AssetScopeFilter) => void;
  setSkillDeptFilter: (f: DeptFilter) => void;
  setSkillRegionFilter: (f: RegionFilter) => void;
  setSkillScopeFilter: (f: AssetScopeFilter) => void;
  setToolDeptFilter: (f: DeptFilter) => void;
  setToolRegionFilter: (f: RegionFilter) => void;
  setToolScopeFilter: (f: AssetScopeFilter) => void;
  setToolEfficiencyFilter: (f: CategoryFilter) => void;
  setKbFilter: (id: string) => void;
  setKbSearch: (q: string) => void;
  setKbDeptFilter: (f: DeptFilter) => void;
  setKbRegionFilter: (f: RegionFilter) => void;
  setKbEfficiencyFilter: (f: CategoryFilter) => void;
  filteredAgents: () => PrototypeAgentSeed[];
  filteredSkills: () => PrototypeSkillSeed[];
  filteredTools: () => PrototypeToolSeed[];
  filteredKbDocs: () => PrototypeKbDocument[];
  bumpAgentInvokes: (id: string) => void;
  bumpSkillInvokes: (id: string) => void;
  bumpToolInvokes: (id: string) => void;
  toggleAutomation: (id: string) => void;
  markAutomationRun: (id: string) => void;
  dismissToast: () => void;
  showToast: (msg: string) => void;
}

/**
 * 导入的 zip 同时留档为原包：解析只取元信息，详情页的文件树与「下载原包」
 * 都需要原始字节。失败不阻断导入——元信息已经解析出来了，缺的只是文件树。
 */
async function retainImportedPackage(file: File, tagMaterial = false) {
  if (!file.name.toLowerCase().endsWith('.zip')) return undefined;
  if (packageUploadSizeError(file)) return undefined;
  try {
    const [uploaded, tags] = await Promise.all([
      uploadWorkspacePackage(file),
      tagMaterial ? tagAgentMaterial(file) : undefined,
    ]);
    if (!isPackageUploadContextCurrent(uploaded)) {
      await deleteWorkspaceBlob(uploaded).catch(() => undefined);
      return undefined;
    }
    return {
      ...tags,
      id: uploaded.id,
      url: uploaded.url,
      name: uploaded.name,
      size: uploaded.size,
      uploadedAt: new Date().toISOString(),
    };
  } catch {
    return undefined;
  }
}

let marketplaceBootstrapGeneration = 0;
let globalToolsLoaded = false;
let globalToolsLoading: Promise<ToolCatalogSnapshot> | null = null;
let globalToolsSnapshot: ToolCatalogSnapshot = { tools: [] };
let globalToolsEpoch = 0;
const GLOBAL_TOOL_SAVE_KEY = 'global-tools';
const immediateToolSaveChains = new Map<string, Promise<MarketplaceSaveResult>>();

/** 全局工具目录只加载一次；切换 workspace 时复用同一份快照。 */
function ensureGlobalToolsLoaded(): Promise<ToolCatalogSnapshot | null> {
  if (!useWorkspaceStore.getState().apiConnected) return Promise.resolve(null);
  if (globalToolsLoaded) return Promise.resolve(globalToolsSnapshot);
  if (globalToolsLoading) return globalToolsLoading;
  const requestEpoch = globalToolsEpoch;
  const request = loadTools({ throwOnRemoteError: true })
    .then((snapshot) => {
      if (requestEpoch !== globalToolsEpoch) return globalToolsSnapshot;
      globalToolsSnapshot = snapshot;
      globalToolsLoaded = true;
      return snapshot;
    }, (error) => {
      // 本地编辑或显式重试已使这次请求失效，不能再把旧错误传播给当前启动流程。
      if (requestEpoch !== globalToolsEpoch) return globalToolsSnapshot;
      throw error;
    });
  globalToolsLoading = request;
  void request.then(
    () => {
      if (globalToolsLoading === request) globalToolsLoading = null;
    },
    () => {
      if (globalToolsLoading === request) globalToolsLoading = null;
    },
  );
  return request;
}

/** API 重连后允许重新读取一次全局目录。 */
export function invalidateGlobalToolsCache() {
  globalToolsEpoch += 1;
  globalToolsLoaded = false;
  globalToolsSnapshot = { tools: [] };
  globalToolsLoading = null;
}

function invalidateGlobalToolsAfterSaveFailure() {
  // 保留当前页面上的本地草稿，但允许下次 bootstrap 从服务端重新读取。
  globalToolsLoaded = false;
  globalToolsEpoch += 1;
}

type CatalogResource = 'agents' | 'skills' | 'tools' | 'kb-docs' | 'automations';

function catalogOnline() {
  return useWorkspaceStore.getState().apiConnected;
}

function stampIfNew<T extends { createdAt?: string; updatedAt?: string }>(item: T, isNew: boolean): T {
  if (!isNew) return item;
  const now = new Date().toISOString();
  return { ...item, createdAt: item.createdAt || now, updatedAt: item.updatedAt || now };
}

type CatalogListName = 'agents' | 'skills' | 'tools' | 'automations' | 'kbDocs';

function commitCatalogRow(
  resource: CatalogResource,
  listName: CatalogListName,
  stamped: { id: string; updatedAt?: string },
  previous: { id: string; updatedAt?: string } | undefined,
  creating: boolean,
  get: () => {
    showToast: (message: string) => void;
    agents: { id: string }[];
    skills: { id: string }[];
    tools: { id: string }[];
    automations: { id: string }[];
    kbDocs: { id: string }[];
  },
  set: (partial: Record<string, unknown>) => void,
) {
  if (!catalogOnline()) return;
  void writeCatalogItem(
    resource,
    stamped as unknown as Record<string, unknown>,
    creating,
    previous?.updatedAt,
  )
    .then((saved) => {
      const list = get()[listName];
      set({
        [listName]: list.map((item) => (item.id === stamped.id ? { ...stamped, ...saved } : item)),
      });
    })
    .catch(async (error: unknown) => {
      if (error instanceof CatalogConflictError) {
        const fresh = await fetchCatalogItemApi(resource, stamped.id).catch(() => null);
        if (fresh) {
          const list = get()[listName];
          set({
            [listName]: list.map((item) => (item.id === stamped.id ? fresh : item)),
          });
        }
        get().showToast('这条记录已被其他人更新，已拉取最新内容');
        return;
      }
      const list = get()[listName];
      const current = list.find((item) => item.id === stamped.id);
      if (current && JSON.stringify(current) === JSON.stringify(stamped)) {
        set({
          [listName]: previous
            ? list.map((item) => (item.id === stamped.id ? previous : item))
            : list.filter((item) => item.id !== stamped.id),
        });
      }
      useDataFetchNotice.getState().markFailed();
      get().showToast(DATA_FETCH_FAILED_MESSAGE);
    });
}

async function writeCatalogItem(
  resource: CatalogResource,
  item: Record<string, unknown>,
  isNew: boolean,
  expectedUpdatedAt?: string,
) {
  if (resource === 'agents') {
    const { linkedSkills: _linkedSkills, ...writable } = item;
    item = writable;
  }
  const body =
    !isNew && (resource === 'skills' || expectedUpdatedAt)
      ? { ...item, expectedUpdatedAt: expectedUpdatedAt ?? null }
      : item;
  return saveCatalogItemApi(resource, body, isNew);
}

function withUpsertedTool(
  tools: PrototypeToolSeed[],
  tool: PrototypeToolSeed,
  isNew: boolean,
): PrototypeToolSeed[] {
  if (isNew) return [tool, ...tools.filter((item) => item.id !== tool.id)];
  return tools.map((item) =>
    item.id === tool.id
      ? typeof item.invokes === 'number'
        ? { ...tool, invokes: item.invokes }
        : tool
      : item,
  );
}

export const useMarketplaceStore = create<MarketplaceState>((set, get) => ({
  ready: false,
  loadError: null,
  agents: [],
  skills: [],
  tools: [],
  automations: [],
  kbDocs: [],
  agentFilter: 'all',
  skillFilter: 'all',
  agentBusinessFilter: 'all',
  skillBusinessFilter: 'all',
  agentSearch: '',
  skillSearch: '',
  toolSearch: '',
  agentDeptFilter: 'all',
  agentRegionFilter: 'all',
  agentScopeFilter: 'all',
  skillDeptFilter: 'all',
  skillRegionFilter: 'all',
  skillScopeFilter: 'all',
  toolDeptFilter: 'all',
  toolRegionFilter: 'all',
  toolScopeFilter: 'all',
  toolEfficiencyFilter: 'all',
  kbFilter: 'all',
  kbSearch: '',
  kbDeptFilter: 'all',
  kbRegionFilter: 'all',
  kbEfficiencyFilter: 'all',
  toast: null,

  bootstrap: async () => {
    const generation = ++marketplaceBootstrapGeneration;
    const preservedTools = get().tools;
    set({
      ready: false,
      loadError: null,
      agents: [],
      skills: [],
      // 工具是全局目录，workspace 切换时保留已加载内容，避免闪空或分叉。
      tools: preservedTools,
      automations: [],
      kbDocs: [],
    });
    const [workspaceResult, toolsResult] = await Promise.allSettled([
      loadMarketplace({ throwOnRemoteError: true }),
      ensureGlobalToolsLoaded(),
    ]);

    // 工具结果不属于某次 workspace 请求；即使切换期间返回，也可安全更新全局目录。
    if (toolsResult.status === 'fulfilled' && toolsResult.value) {
      globalToolsSnapshot = toolsResult.value;
      set({ tools: toolsResult.value.tools ?? [] });
    }

    if (
      generation !== marketplaceBootstrapGeneration
    ) {
      return;
    }

    if (workspaceResult.status === 'fulfilled') {
      const snapshot = workspaceResult.value;
      const toolError =
        toolsResult.status === 'rejected'
          ? toolsResult.reason instanceof Error
            ? toolsResult.reason.message
            : '工具目录加载失败'
          : null;
      set({
        agents: backfillAgentSeedMetadata(snapshot.agents ?? []),
        skills: snapshot.skills ?? [],
        // 工具只接受 /api/v1/tools 的全局快照，禁止 workspace 响应中的旧 tools 回灌。
        automations: snapshot.automations ?? [],
        kbDocs: snapshot.kbDocs ?? [],
        ready: true,
        loadError: toolError,
      });
      return;
    }

    set({
      ready: true,
      loadError:
        workspaceResult.reason instanceof Error
          ? workspaceResult.reason.message
          : '市场数据加载失败',
    });
  },

  persist: () => {
    const persistLatest = () => {
      const { agents, skills, automations, kbDocs } = get();
      // workspace marketplace 只保存 workspace 资产；tools 已迁移到全局 API。
      scheduleSaveMarketplace({
        agents,
        skills,
        automations,
        kbDocs,
      });
    };
    persistLatest();
  },

  persistTools: () => {
    const persistLatest = () => {
      const tools = get().tools;
      // 先更新进程内全局快照，workspace 切换期间不会把待防抖写入的编辑冲回旧目录。
      globalToolsEpoch += 1;
      globalToolsSnapshot = { ...globalToolsSnapshot, tools };
      globalToolsLoaded = useWorkspaceStore.getState().apiConnected;
      const saveEpoch = globalToolsEpoch;
      scheduleSaveTools({ tools }, 600, (result) => {
        // 防抖写入失败时，当前内存快照只是本地草稿；下次切换/重连必须重拉服务端版本。
        // 仅处理仍代表最新编辑的回调，避免旧请求把后续成功编辑标成失效。
        if (result.synced || saveEpoch !== globalToolsEpoch) return;
        invalidateGlobalToolsAfterSaveFailure();
      });
    };
    const pendingImmediateSave = immediateToolSaveChains.get(GLOBAL_TOOL_SAVE_KEY);
    if (pendingImmediateSave) {
      void pendingImmediateSave.then(persistLatest, persistLatest);
      return;
    }
    persistLatest();
  },

  saveAgentNow: async (agent) => {
    if (!catalogOnline()) throw new Error('后端未连接，审批尚未生效');
    const previous = get().agents.find(item => item.id === agent.id);
    const saved = await writeCatalogItem('agents', agent as unknown as Record<string, unknown>, false, previous?.updatedAt);
    set(state => ({ agents: state.agents.map(item => item.id === agent.id ? { ...agent, ...saved } : item) }));
  },

  upsertAgent: (agent, isNew = false) => {
    const previous = get().agents.find((item) => item.id === agent.id);
    const stamped = stampIfNew(agent, isNew);
    const creating = isNew || !previous;
    set((s) => ({
      agents: isNew
        ? [stamped, ...s.agents.filter((item) => item.id !== stamped.id)]
        : s.agents.map((item) => (item.id === stamped.id ? stamped : item)),
    }));
    void commitCatalogRow('agents', 'agents', stamped, previous, creating, get, set);
  },

  upsertSkill: (skill, isNew = false) => {
    const previous = get().skills.find((item) => item.id === skill.id);
    const stamped = stampIfNew(skill, isNew);
    const creating = isNew || !previous;
    set((s) => ({
      skills: isNew
        ? [stamped, ...s.skills.filter((item) => item.id !== stamped.id)]
        : s.skills.map((item) => (item.id === stamped.id ? stamped : item)),
    }));
    void commitCatalogRow('skills', 'skills', stamped, previous, creating, get, set);
  },

  upsertTool: (tool, isNew = false) => {
    const previous = get().tools.find((item) => item.id === tool.id);
    const creating = isNew || !previous;
    set((s) => ({
      tools: withUpsertedTool(s.tools, tool, creating),
    }));
    const stamped = get().tools.find((item) => item.id === tool.id) ?? tool;
    void commitCatalogRow('tools', 'tools', stamped, previous, creating, get, set);
  },

  saveToolNow: async (tool, isNew = false) => {
    const previous = immediateToolSaveChains.get(GLOBAL_TOOL_SAVE_KEY);
    const run = async (): Promise<MarketplaceSaveResult> => {
      if (!catalogOnline()) return { synced: false, reason: 'offline' };
      const current = get();
      const existed = current.tools.find((item) => item.id === tool.id);
      const creating = isNew || !existed;
      const merged = withUpsertedTool(current.tools, tool, creating).find((item) => item.id === tool.id) ?? tool;
      try {
        const saved = await writeCatalogItem(
          'tools',
          merged as unknown as Record<string, unknown>,
          creating,
          (existed as { updatedAt?: string } | undefined)?.updatedAt,
        );
        const tools = withUpsertedTool(get().tools, { ...merged, ...saved } as PrototypeToolSeed, creating);
        globalToolsEpoch += 1;
        globalToolsSnapshot = { ...globalToolsSnapshot, tools };
        globalToolsLoaded = true;
        set({ tools });
        return { synced: true };
      } catch (error) {
        invalidateGlobalToolsAfterSaveFailure();
        return {
          synced: false,
          reason: 'failed',
          detail: error instanceof Error ? error.message : 'HTTP 500',
        };
      }
    };
    const operation = previous ? previous.then(run, run) : run();
    immediateToolSaveChains.set(GLOBAL_TOOL_SAVE_KEY, operation);
    void operation.then(
      () => {
        if (immediateToolSaveChains.get(GLOBAL_TOOL_SAVE_KEY) === operation) {
          immediateToolSaveChains.delete(GLOBAL_TOOL_SAVE_KEY);
        }
      },
      () => {
        if (immediateToolSaveChains.get(GLOBAL_TOOL_SAVE_KEY) === operation) {
          immediateToolSaveChains.delete(GLOBAL_TOOL_SAVE_KEY);
        }
      },
    );
    return operation;
  },

  saveSkillNow: async (skill, isNew, expectedUpdatedAt) => {
    if (!catalogOnline()) return { synced: false, reason: 'offline' };
    try {
      const stamped = stampIfNew(skill, isNew);
      const saved = await writeCatalogItem('skills', stamped as unknown as Record<string, unknown>, isNew, expectedUpdatedAt);
      const item = { ...stamped, ...saved } as PrototypeSkillSeed;
      set(state => ({ skills: [item, ...state.skills.filter(s => s.id !== item.id)] }));
      return { synced: true };
    } catch (error) {
      return { synced: false, reason: 'failed', detail: error instanceof Error ? error.message : '保存失败' };
    }
  },

  deleteSkillNow: async (id) => {
    if (!useWorkspaceStore.getState().apiConnected) return { synced: false, reason: 'offline' };
    const current = get();
    const skill = current.skills.find((item) => item.id === id);
    if (!skill) return { synced: false, reason: 'failed', detail: 'Skill 不存在，请刷新列表' };
    if (skill.published) return { synced: false, reason: 'failed', detail: '仅可删除已下架的 Skill' };
    const skills = current.skills.filter((item) => item.id !== id);
    const agents = current.agents.map((agent) => ({
      ...agent,
      skillIds: agent.skillIds.filter((skillId) => skillId !== id),
    }));
    // 保存期间的其他编辑也必须使用删除后的快照，避免排队写入把 Skill 恢复。
    set({ skills, agents });
    let result: MarketplaceSaveResult;
    try {
      await deleteCatalogItemApi('skills', id);
      result = { synced: true };
    } catch (error) {
      result = {
        synced: false,
        reason: 'failed',
        detail: error instanceof Error ? error.message : 'HTTP 500',
      };
    }
    if (!result.synced) {
      const boundAgentIds = new Set(current.agents.filter((agent) => agent.skillIds.includes(id)).map((agent) => agent.id));
      set((state) => ({
        skills: state.skills.some((item) => item.id === id) ? state.skills : [...state.skills, skill],
        agents: state.agents.map((agent) => boundAgentIds.has(agent.id) && !agent.skillIds.includes(id)
          ? { ...agent, skillIds: [...agent.skillIds, id] } : agent),
      }));
    }
    return result;
  },

  deleteToolNow: async (id) => {
    const previous = immediateToolSaveChains.get(GLOBAL_TOOL_SAVE_KEY);
    const run = async (): Promise<MarketplaceSaveResult> => {
      const current = get();
      if (!current.tools.some((item) => item.id === id)) return { synced: true };
      if (!catalogOnline()) return { synced: false, reason: 'offline' };
      try {
        await deleteCatalogItemApi('tools', id);
      } catch (error) {
        invalidateGlobalToolsAfterSaveFailure();
        return {
          synced: false,
          reason: 'failed',
          detail: error instanceof Error ? error.message : 'HTTP 500',
        };
      }
      const tools = get().tools.filter((item) => item.id !== id);
      globalToolsEpoch += 1;
      globalToolsSnapshot = { ...globalToolsSnapshot, tools };
      globalToolsLoaded = true;
      set({ tools });
      return { synced: true };
    };
    const operation = previous ? previous.then(run, run) : run();
    immediateToolSaveChains.set(GLOBAL_TOOL_SAVE_KEY, operation);
    void operation.then(
      () => {
        if (immediateToolSaveChains.get(GLOBAL_TOOL_SAVE_KEY) === operation) {
          immediateToolSaveChains.delete(GLOBAL_TOOL_SAVE_KEY);
        }
      },
      () => {
        if (immediateToolSaveChains.get(GLOBAL_TOOL_SAVE_KEY) === operation) {
          immediateToolSaveChains.delete(GLOBAL_TOOL_SAVE_KEY);
        }
      },
    );
    return operation;
  },

  upsertAutomation: (automation, isNew = false) => {
    const previous = get().automations.find((item) => item.id === automation.id);
    const creating = isNew || !previous;
    set((s) => ({
      automations: isNew
        ? [automation, ...s.automations.filter((item) => item.id !== automation.id)]
        : s.automations.map((item) => (item.id === automation.id ? automation : item)),
    }));
    void commitCatalogRow('automations', 'automations', automation, previous, creating, get, set);
  },

  upsertKbDoc: (doc, isNew = false) => {
    const previous = get().kbDocs.find((item) => item.id === doc.id);
    const creating = isNew || !previous;
    set((s) => ({
      kbDocs: isNew
        ? [doc, ...s.kbDocs.filter((item) => item.id !== doc.id)]
        : s.kbDocs.map((item) => (item.id === doc.id ? doc : item)),
    }));
    void commitCatalogRow('kb-docs', 'kbDocs', doc, previous, creating, get, set);
  },

  uploadKbFile: async (file) => {
    const { kbFilter } = get();
    const docId = `kb-upload-${Date.now()}`;
    const baseDoc = { ...kbDocFromFile(file, kbFilter), id: docId, indexed: false };
    get().upsertKbDoc(baseDoc, true);
    get().showToast('文档已入库，正在解析…');

    try {
      const content = await readKbFileAsText(file);
      const parsed = await parseKbDocument({
        filename: file.name,
        content,
        sizeBytes: file.size,
      });
      const chunkTexts = parsed.chunks.map((c) => c.text);
      get().upsertKbDoc(
        {
          ...baseDoc,
          chunks: parsed.chunkCount,
          chunkTexts,
          indexed: false,
          desc: parsed.preview.slice(0, 160) || baseDoc.desc,
          tags: [...new Set([...baseDoc.tags, '已解析', '待审批'])],
        },
        false,
      );
      get().showToast(`「${baseDoc.title}」解析完成，已提交上架审批`);
    } catch {
      get().showToast(`「${baseDoc.title}」解析失败，请稍后重试`);
    }
    return docId;
  },

  importSkillFile: async (file) => {
    const sizeError = packageUploadSizeError(file);
    if (sizeError) {
      get().showToast(sizeError);
      return [];
    }
    try {
      const items = await parseSkillUpload(file);
      const importedSkills: PrototypeSkillSeed[] = [];
      const userName = getCurrentUserName() || 'Imported';
      const userId = getCurrentUserId();
      const packageBlob =
        items.length > 0 && items.some((item) => !item.packageBlob)
          ? await retainImportedPackage(file)
          : undefined;

      const stamp = new Date().toISOString();
      for (const parsed of items) {
        const idTaken = get().skills.some((s) => s.id === parsed.id);
        const resolvedPackageBlob = parsed.packageBlob ?? packageBlob;
        const skill: PrototypeSkillSeed = {
          ...(idTaken
            ? { ...parsed, id: `skill-import-${Date.now()}-${importedSkills.length}` }
            : parsed),
          publisher: userName,
          publisherUserId: userId || parsed.publisherUserId,
          author: parsed.author || userName,
          published: false,
          visibility: parsed.visibility === 'org' || parsed.visibility === 'private'
            ? parsed.visibility
            : 'public',
          packageBlob: resolvedPackageBlob,
          createdAt: parsed.createdAt || stamp,
          ...(resolvedPackageBlob || parsed.caseAttachments?.length
            ? { contentUpdatedAt: stamp }
            : {}),
          updatedAt: stamp,
        };

        get().upsertSkill(skill, true);
        importedSkills.push(skill);
      }

      if (importedSkills.length > 0) {
        const names = importedSkills.map((s) => s.name).join('、');
        get().showToast(
          importedSkills.length === 1
            ? `已导入技能「${names}」（列表顶部 · 可筛「我构建的」）`
            : `已导入 ${importedSkills.length} 个技能：${names}`,
        );
      } else {
        get().showToast('未能识别有效的 Skill 包（支持 .skill.zip / SKILL.md / JSON）');
      }
      return importedSkills;
    } catch (error) {
      get().showToast(
        packageZipErrorMessage(
          error,
          'Skill 包解析失败，请检查 ZIP / SKILL.md / JSON 格式',
        ),
      );
      return [];
    }
  },

  importAgentFile: async (file) => {
    const sizeError = packageUploadSizeError(file);
    if (sizeError) {
      get().showToast(sizeError);
      return [];
    }
    try {
      const items = await parseAgentUpload(file);
      const imported: PrototypeAgentSeed[] = [];
      const userName = getCurrentUserName() || 'Imported';
      const userId = getCurrentUserId();
      const packageBlob =
        items.length > 0 && items.some((item) => !item.packageBlob)
          ? await retainImportedPackage(file, true)
          : undefined;

      for (const parsed of items) {
        const idTaken = get().agents.some((a) => a.id === parsed.id);
        const agent: PrototypeAgentSeed = {
          ...(idTaken
            ? { ...parsed, id: `agent-import-${Date.now()}-${imported.length}` }
            : parsed),
          publisher: userName,
          publisherUserId: userId || parsed.publisherUserId,
          author: parsed.author || userName,
          packageBlob: parsed.packageBlob ?? packageBlob,
        };
        get().upsertAgent(agent, true);
        imported.push(agent);
      }

      if (imported.length > 0) {
        const names = imported.map((a) => a.name).join('、');
        get().showToast(
          imported.length === 1
            ? `已导入专家「${names}」（列表顶部 · 可筛「我构建的」）`
            : `已导入 ${imported.length} 个专家：${names}`,
        );
      } else {
        get().showToast('未能识别有效的专家包（支持 .agent.zip / JSON）');
      }
      return imported;
    } catch (error) {
      get().showToast(
        packageZipErrorMessage(error, '专家包解析失败，请检查 ZIP / JSON 格式'),
      );
      return [];
    }
  },

  syncKbIndex: () => {
    const pending = get().kbDocs.filter((d) => !d.indexed);
    if (!pending.length) {
      void (async () => {
        const result = await rebuildKbVectorIndex(get().kbDocs);
        get().showToast(result.message ?? '知识库索引已是最新');
      })();
      return;
    }
    get().showToast('正在同步 Milvus 向量索引…');
    let i = 0;
    const timer = setInterval(() => {
      if (i >= pending.length) {
        clearInterval(timer);
        for (const doc of get().kbDocs.filter((item) => pending.some((row) => row.id === item.id))) {
          void commitCatalogRow('kb-docs', 'kbDocs', doc, pending.find((row) => row.id === doc.id), false, get, set);
        }
        void (async () => {
          const result = await rebuildKbVectorIndex(get().kbDocs);
          get().showToast(result.message ?? `同步完成 · ${pending.length} 篇文档已索引`);
        })();
        return;
      }
      const id = pending[i].id;
      set((s) => ({
        kbDocs: s.kbDocs.map((d) =>
          d.id === id
            ? { ...d, indexed: true, chunks: d.chunks || Math.floor(Math.random() * 100 + 30) }
            : d,
        ),
      }));
      i++;
    }, 400);
  },

  getPublishedAgents: () => get().agents.filter((a) => a.published),
  getPublishedSkills: () => get().skills.filter((s) => s.published),
  getPublishedTools: () => get().tools.filter((t) => t.published),

  setAgentFilter: (f) => set({ agentFilter: f }),
  setSkillFilter: (f) => set({ skillFilter: f }),
  setAgentBusinessFilter: (f) => set({ agentBusinessFilter: f }),
  setSkillBusinessFilter: (f) => set({ skillBusinessFilter: f }),
  setAgentSearch: (q) => set({ agentSearch: q }),
  setSkillSearch: (q) => set({ skillSearch: q }),
  setToolSearch: (q) => set({ toolSearch: q }),
  setAgentDeptFilter: (f) => set({ agentDeptFilter: f }),
  setAgentRegionFilter: (f) => set({ agentRegionFilter: f }),
  setAgentScopeFilter: (f) => set({ agentScopeFilter: f }),
  setSkillDeptFilter: (f) => set({ skillDeptFilter: f }),
  setSkillRegionFilter: (f) => set({ skillRegionFilter: f }),
  setSkillScopeFilter: (f) => set({ skillScopeFilter: f }),
  setToolDeptFilter: (f) => set({ toolDeptFilter: f }),
  setToolRegionFilter: (f) => set({ toolRegionFilter: f }),
  setToolScopeFilter: (f) => set({ toolScopeFilter: f }),
  setToolEfficiencyFilter: (f) => set({ toolEfficiencyFilter: f }),
  setKbFilter: (id) => set({ kbFilter: id }),
  setKbSearch: (q) => set({ kbSearch: q }),
  setKbDeptFilter: (f) => set({ kbDeptFilter: f }),
  setKbRegionFilter: (f) => set({ kbRegionFilter: f }),
  setKbEfficiencyFilter: (f) => set({ kbEfficiencyFilter: f }),

  filteredAgents: () => {
    const {
      agents,
      agentBusinessFilter,
      agentSearch,
      agentDeptFilter,
      agentRegionFilter,
      agentScopeFilter,
    } = get();
    const q = agentSearch.trim().toLowerCase();
    const userId = getCurrentUserId();
    const userName = getCurrentUserName();
    const affiliation = getCurrentOrgAffiliation();
    const role = getCurrentPlatformRole();
    return agents.filter((a) => {
      if (agentBusinessFilter !== 'all') {
        if (resolveAgentBusinessScenario(a) !== agentBusinessFilter) return false;
      }
      if (q && !`${a.name} ${a.desc} ${a.bizLine}`.toLowerCase().includes(q)) return false;
      return matchesAssetOrgFilters(
        {
          ...a,
          ownerDeptIds: a.ownerDeptIds?.length ? a.ownerDeptIds : [a.homeTag],
        },
        {
          deptFilter: agentDeptFilter,
          regionFilter: agentRegionFilter,
          scopeFilter: agentScopeFilter,
          currentUserId: userId,
          currentUserName: userName,
          affiliation,
          role,
        },
      );
    });
  },

  filteredSkills: () => {
    const {
      skills,
      skillBusinessFilter,
      skillSearch,
      skillDeptFilter,
      skillRegionFilter,
      skillScopeFilter,
    } = get();
    const q = skillSearch.trim().toLowerCase();
    const userId = getCurrentUserId();
    const userName = getCurrentUserName();
    const affiliation = getCurrentOrgAffiliation();
    const role = getCurrentPlatformRole();
    return skills.filter((s) => {
      if (skillBusinessFilter !== 'all') {
        if (resolveSkillBusinessScenario(s) !== skillBusinessFilter) return false;
      }
      if (
        q &&
        !`${s.name} ${s.nameZh ?? ''} ${s.nameEn ?? ''} ${s.desc} ${s.descZh ?? ''} ${s.descEn ?? ''} ${(s.tags ?? []).join(' ')} ${skillHubSearchTerms(s.hubTags).join(' ')} ${(s.searchKeywords ?? []).join(' ')}`
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return matchesAssetOrgFilters(s, {
        deptFilter: skillDeptFilter,
        regionFilter: skillRegionFilter,
        scopeFilter: skillScopeFilter,
        currentUserId: userId,
        currentUserName: userName,
        affiliation,
        role,
      });
    });
  },

  filteredTools: () => {
    const {
      tools,
      toolSearch,
      toolDeptFilter,
      toolRegionFilter,
      toolScopeFilter,
      toolEfficiencyFilter,
    } = get();
    const q = toolSearch.trim().toLowerCase();
    const userId = getCurrentUserId();
    const userName = getCurrentUserName();
    const affiliation = getCurrentOrgAffiliation();
    const role = getCurrentPlatformRole();
    return tools.filter((t) => {
      if (q && !`${t.name} ${t.desc} ${t.tags.join(' ')}`.toLowerCase().includes(q)) return false;
      if (toolEfficiencyFilter !== 'all') {
        const blob = `${t.desc} ${(t.scenarioTags ?? []).join(' ')} ${t.tags.join(' ')}`;
        const hit =
          toolEfficiencyFilter === 'office'
            ? /办公提效|编码助手|通用对话|企业协作|PPT|会议/.test(blob)
            : toolEfficiencyFilter === 'manage'
              ? /管理提效|价格|评论|零售|舆情|问卷/.test(blob)
              : /流程提效|招聘|培训|JD|面试|准入/.test(blob);
        if (!hit) return false;
      }
      return matchesAssetOrgFilters(t, {
        deptFilter: toolDeptFilter,
        regionFilter: toolRegionFilter,
        scopeFilter: toolScopeFilter,
        currentUserId: userId,
        currentUserName: userName,
        affiliation,
        role,
      });
    });
  },

  filteredKbDocs: () => {
    const { kbDocs, kbFilter, kbSearch, kbDeptFilter, kbRegionFilter, kbEfficiencyFilter } = get();
    const q = kbSearch.trim().toLowerCase();
    const DEPT_COLLECTIONS: Record<string, string[]> = {
      gtm: ['gtm'],
      mkt: ['mkt'],
      ecommerce: ['ecommerce'],
      retail: ['retail'],
      service: ['service'],
      channel: ['channel'],
      hr: ['hr'],
      finance: ['finance'],
      quality: ['quality'],
    };
    return kbDocs.filter((d) => {
      if (kbFilter !== 'all' && d.collection !== kbFilter) return false;
      if (q && !`${d.title} ${d.desc} ${d.tags.join(' ')}`.toLowerCase().includes(q)) return false;
      if (kbDeptFilter !== 'all') {
        const cols = DEPT_COLLECTIONS[kbDeptFilter] ?? [kbDeptFilter];
        if (!cols.includes(d.collection) && d.collection !== 'public' && d.collection !== 'other') {
          return false;
        }
      }
      if (kbRegionFilter !== 'all') {
        const regionLabels: Record<string, string[]> = {
          china: ['中国', 'china', 'CN'],
          apac: ['亚太', 'apac', 'APAC'],
          mea: ['中东', 'mea', 'MEA'],
          latam: ['拉美', 'latam', 'LATAM', 'MX'],
          europe: ['欧洲', 'EU', 'europe'],
          eurasia: ['欧亚', 'eurasia', '俄罗斯', 'russia'],
        };
        const keys = regionLabels[kbRegionFilter] ?? [];
        const blob = `${d.title} ${d.desc} ${d.tags.join(' ')}`;
        if (keys.length && !keys.some((k) => blob.toLowerCase().includes(k.toLowerCase()))) {
          // 无区域线索的文档在筛选区域时仍保留（公共知识）
          if (d.collection !== 'public') return false;
        }
      }
      if (kbEfficiencyFilter !== 'all') {
        const blob = `${d.title} ${d.desc} ${d.tags.join(' ')}`;
        const hit =
          kbEfficiencyFilter === 'office'
            ? /平台|指南|Agent|文档|办公|会议|PPT/.test(blob)
            : kbEfficiencyFilter === 'manage'
              ? /价格|offer|评论|零售|舆情|问卷|洞察|返利|价盘/.test(blob)
              : /招聘|JD|简历|培训|Nova|SOP|客诉|合规|审计/.test(blob);
        if (!hit) return false;
      }
      return true;
    });
  },

  bumpAgentInvokes: (id) => {
    const previous = get().agents.find((item) => item.id === id);
    if (!previous) return;
    const next = { ...previous, invokes: previous.invokes + 1 };
    set((s) => ({ agents: s.agents.map((item) => (item.id === id ? next : item)) }));
    void commitCatalogRow('agents', 'agents', next, previous, false, get, set);
  },

  bumpSkillInvokes: (id) => {
    const previous = get().skills.find((item) => item.id === id);
    if (!previous) return;
    const next = { ...previous, invokes: previous.invokes + 1 };
    set((s) => ({ skills: s.skills.map((item) => (item.id === id ? next : item)) }));
    void commitCatalogRow('skills', 'skills', next, previous, false, get, set);
  },

  bumpToolInvokes: (id) => {
    const previous = get().tools.find((item) => item.id === id);
    if (!previous) return;
    const next = { ...previous, invokes: previous.invokes + 1 };
    set((s) => ({ tools: s.tools.map((item) => (item.id === id ? next : item)) }));
    const send = () => {
      const latest = get().tools.find((item) => item.id === id);
      if (!latest || !catalogOnline()) return;
      void writeCatalogItem(
        'tools',
        latest as unknown as Record<string, unknown>,
        false,
        (latest as { updatedAt?: string }).updatedAt,
      ).catch(
        () => {
          useDataFetchNotice.getState().markFailed();
        },
      );
    };
    const pending = immediateToolSaveChains.get(GLOBAL_TOOL_SAVE_KEY);
    if (pending) void pending.then(send, send);
    else send();
  },

  toggleAutomation: (id) => {
    const previous = get().automations.find((item) => item.id === id);
    set((s) => ({
      automations: s.automations.map((item) =>
        item.id === id ? { ...item, enabled: !item.enabled } : item,
      ),
      toast: previous ? `${previous.enabled ? '已暂停' : '已启用'}自动化` : null,
    }));
    const updated = get().automations.find((item) => item.id === id);
    if (updated) void commitCatalogRow('automations', 'automations', updated, previous, false, get, set);
  },

  markAutomationRun: (id) => {
    const previous = get().automations.find((item) => item.id === id);
    set((s) => ({
      automations: s.automations.map((item) => (item.id === id ? { ...item, lastRun: '刚刚' } : item)),
    }));
    const updated = get().automations.find((item) => item.id === id);
    if (updated) void commitCatalogRow('automations', 'automations', updated, previous, false, get, set);
  },

  dismissToast: () => set({ toast: null }),
  showToast: (msg) => set({ toast: msg }),
}));
