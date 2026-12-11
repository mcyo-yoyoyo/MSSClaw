/**
 * [INPUT]: 接收区域或领域字典列表及拖拽/移动的起止索引。
 * [OUTPUT]: 导出 reorderDictionaryEntries，返回重排后的列表与需要持久化的 sort 变更集。
 * [POS]: 组织权限「部门」页拖拽排序和上下移按钮共用的纯函数，便于测试且避免重复更新。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type SortableDictionaryItem = {
  id: string;
  sort: number;
};

export function reorderDictionaryEntries<T extends SortableDictionaryItem>(
  entries: readonly T[],
  fromIndex: number,
  toIndex: number,
): { next: T[]; updates: Array<{ id: string; sort: number }> } {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= entries.length ||
    toIndex >= entries.length ||
    fromIndex === toIndex
  ) {
    return { next: [...entries], updates: [] };
  }

  const moved = [...entries];
  const [picked] = moved.splice(fromIndex, 1);
  if (!picked) return { next: [...entries], updates: [] };
  moved.splice(toIndex, 0, picked);

  const updates: Array<{ id: string; sort: number }> = [];
  const next = moved.map((entry, index) => {
    if (entry.sort !== index) {
      updates.push({ id: entry.id, sort: index });
      return { ...entry, sort: index };
    }
    return entry;
  });

  return { next, updates };
}
