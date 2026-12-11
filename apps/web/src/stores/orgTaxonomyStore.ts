/**
 * [INPUT]: 从 /api/v1/org/taxonomy 读取启用的区域与领域字典。
 * [OUTPUT]: 提供 depts、regions、loaded 状态及字典刷新与维护操作。
 * [POS]: 门户侧栏、首页筛选与后台部门管理共用的响应式组织字典 store。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { create } from 'zustand';
import {
  DEFAULT_HQ_DEPTS,
  DEFAULT_REGIONS,
  setOrgTaxonomy,
  type DeptId,
  type OrgUnit,
  type RegionId,
} from '@/domain/orgTaxonomy';
import { apiUrl, fetchWithTimeout, isApiEnabled } from '@/api/client';
import { useDataFetchNotice } from '@/domain/dataFetchNotice';
import { canUsePlatformDocsApi, scheduleSavePlatformDoc } from '@/api/platformDocsApi';

function slugFromLabel(label: string, prefix: 'd' | 'r'): string {
  const ascii = label
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '');
  if (ascii && /^[a-z]/.test(ascii)) return ascii.slice(0, 32);
  return `${prefix}_${Date.now().toString(36)}`;
}

function persist(depts: OrgUnit[], regions: OrgUnit[]) {
  setOrgTaxonomy(depts, regions);
  if (!canUsePlatformDocsApi()) return;
  void scheduleSavePlatformDoc('org-taxonomy', { depts, regions });
}

interface OrgTaxonomyState {
  loaded: boolean;
  depts: OrgUnit[];
  regions: OrgUnit[];
  toast: string | null;
  hydrate: () => void;
  addDept: (label: string, id?: string) => boolean;
  updateDept: (id: DeptId, label: string) => boolean;
  removeDept: (id: DeptId, memberCount?: number) => boolean;
  addRegion: (label: string, id?: string) => boolean;
  updateRegion: (id: RegionId, label: string) => boolean;
  removeRegion: (id: RegionId, memberCount?: number) => boolean;
  resetDefaults: () => void;
  dismissToast: () => void;
}

const initial = { depts: [] as OrgUnit[], regions: [] as OrgUnit[] };
setOrgTaxonomy(initial.depts, initial.regions);

export const useOrgTaxonomyStore = create<OrgTaxonomyState>((set, get) => ({
  loaded: false,
  depts: initial.depts,
  regions: initial.regions,
  toast: null,

  /** 区域、领域以数据库字典为准（组织权限 · 部门维护，只返回启用的） */
  hydrate: () => {
    void (async () => {
      if (!isApiEnabled()) {
        useDataFetchNotice.getState().markFailed();
        const next = { depts: [], regions: [], loaded: false };
        setOrgTaxonomy(next.depts, next.regions);
        set(next);
        return;
      }
      try {
        const res = await fetchWithTimeout(apiUrl('/api/v1/org/taxonomy'), { headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error(`org_taxonomy_${res.status}`);
        const body = (await res.json()) as { regions?: { id: string; name: string }[]; domains?: { id: string; name: string }[] };
        const toUnits = (rows: { id: string; name: string }[] | undefined) => (rows ?? []).map((row) => ({ id: row.id, label: row.name }));
        const next = {
          regions: toUnits(body.regions),
          depts: toUnits(body.domains),
          loaded: true,
        };
        useDataFetchNotice.getState().markOk();
        setOrgTaxonomy(next.depts, next.regions);
        set(next);
      } catch {
        useDataFetchNotice.getState().markFailed();
        const next = { depts: [], regions: [], loaded: false };
        setOrgTaxonomy(next.depts, next.regions);
        set(next);
      }
    })();
  },

  addDept: (label, id) => {
    const trimmed = label.trim();
    if (!trimmed) {
      set({ toast: '请输入部门名称' });
      return false;
    }
    const nextId = (id?.trim() || slugFromLabel(trimmed, 'd')) as DeptId;
    if (get().depts.some((d) => d.id === nextId)) {
      set({ toast: '部门编码已存在' });
      return false;
    }
    const depts = [...get().depts, { id: nextId, label: trimmed }];
    persist(depts, get().regions);
    set({ depts, toast: `已新增部门「${trimmed}」` });
    return true;
  },

  updateDept: (id, label) => {
    const trimmed = label.trim();
    if (!trimmed) {
      set({ toast: '部门名称不能为空' });
      return false;
    }
    const depts = get().depts.map((d) => (d.id === id ? { ...d, label: trimmed } : d));
    persist(depts, get().regions);
    set({ depts, toast: '部门已更新' });
    return true;
  },

  removeDept: (id, memberCount = 0) => {
    if (memberCount > 0) {
      set({ toast: `仍有 ${memberCount} 名成员归属该部门，请先调整成员后再删除` });
      return false;
    }
    if (get().depts.length <= 1) {
      set({ toast: '至少保留一个部门' });
      return false;
    }
    const depts = get().depts.filter((d) => d.id !== id);
    persist(depts, get().regions);
    set({ depts, toast: '部门已删除' });
    return true;
  },

  addRegion: (label, id) => {
    const trimmed = label.trim();
    if (!trimmed) {
      set({ toast: '请输入区域名称' });
      return false;
    }
    const nextId = (id?.trim() || slugFromLabel(trimmed, 'r')) as RegionId;
    if (get().regions.some((r) => r.id === nextId)) {
      set({ toast: '区域编码已存在' });
      return false;
    }
    const regions = [...get().regions, { id: nextId, label: trimmed }];
    persist(get().depts, regions);
    set({ regions, toast: `已新增区域「${trimmed}」` });
    return true;
  },

  updateRegion: (id, label) => {
    const trimmed = label.trim();
    if (!trimmed) {
      set({ toast: '区域名称不能为空' });
      return false;
    }
    const regions = get().regions.map((r) => (r.id === id ? { ...r, label: trimmed } : r));
    persist(get().depts, regions);
    set({ regions, toast: '区域已更新' });
    return true;
  },

  removeRegion: (id, memberCount = 0) => {
    if (memberCount > 0) {
      set({ toast: `仍有 ${memberCount} 名成员归属该区域，请先调整成员后再删除` });
      return false;
    }
    if (get().regions.length <= 1) {
      set({ toast: '至少保留一个区域' });
      return false;
    }
    const regions = get().regions.filter((r) => r.id !== id);
    persist(get().depts, regions);
    set({ regions, toast: '区域已删除' });
    return true;
  },

  resetDefaults: () => {
    const depts = [...DEFAULT_HQ_DEPTS];
    const regions = [...DEFAULT_REGIONS];
    persist(depts, regions);
    set({ depts, regions, toast: '已恢复默认部门与区域' });
  },

  dismissToast: () => set({ toast: null }),
}));
