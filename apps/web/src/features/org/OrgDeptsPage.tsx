/**
 * [INPUT]: 读取组织权限字典接口、编辑权限和 orgDeptOrder 排序纯函数。
 * [OUTPUT]: 导出 OrgDeptsPage，提供区域/领域增删改名、停用启用及物理景深拖拽排序。
 * [POS]: 组织权限「部门」配置页；保存后同步刷新 useOrgTaxonomyStore 驱动首页侧栏更新。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { CenterPageHeader } from '@/components/center/CenterShell';
import { orgAdminApi, type DictionaryEntry, type OrgTaxonomy } from '@/api/orgAdminApi';
import { cn } from '@/lib/utils';
import { useOrgTaxonomyStore } from '@/stores/orgTaxonomyStore';
import { reorderDictionaryEntries } from './orgDeptOrder';
import { btn, ErrorBanner, errorText, notify, Pill, ReadOnlyHint, useOrgEditable } from './orgShared';

type Kind = 'regions' | 'domains';

type DragSession = {
  entry: DictionaryEntry;
  fromIndex: number;
  toIndex: number;
  left: number;
  width: number;
  height: number;
  initialTop: number;
  startY: number;
  currentY: number;
  active: boolean;
};

const DRAG_THRESHOLD_PX = 4;

const KIND_META: Record<Kind, { title: string; hint: string; idPlaceholder: string; namePlaceholder: string }> = {
  regions: {
    title: '区域',
    hint: '拖拽行可调整顺序 · 每个成员属于一个区域',
    idPlaceholder: '编号，如 europe',
    namePlaceholder: '名称，如 欧洲',
  },
  domains: {
    title: '领域',
    hint: '拖拽行可调整顺序 · 每个成员属于一个领域',
    idPlaceholder: '编号，如 legal',
    namePlaceholder: '名称，如 法务',
  },
};

export function OrgDeptsPage() {
  const editable = useOrgEditable('org-depts');
  const [taxonomy, setTaxonomy] = useState<OrgTaxonomy>({ regions: [], domains: [] });
  const [error, setError] = useState<string | null>(null);
  const [savingOrder, setSavingOrder] = useState<Kind | null>(null);

  const reload = async () => {
    setError(null);
    try {
      setTaxonomy(await orgAdminApi.taxonomy());
    } catch (e) {
      setError(errorText(e));
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  /** 改完同步刷新首页侧栏与 AI工具Hub 的筛选项 */
  const run = async (action: () => Promise<unknown>, done: string) => {
    try {
      await action();
      notify(done);
      await reload();
      useOrgTaxonomyStore.getState().hydrate();
      return true;
    } catch (e) {
      notify(errorText(e));
      return false;
    }
  };

  const reorder = async (kind: Kind, fromIndex: number, toIndex: number) => {
    const previous = taxonomy[kind];
    const { next, updates } = reorderDictionaryEntries(previous, fromIndex, toIndex);
    if (!updates.length) return;
    setTaxonomy((current) => ({ ...current, [kind]: next }));
    setSavingOrder(kind);
    try {
      for (const item of updates) {
        await orgAdminApi.updateEntry(kind, item.id, { sort: item.sort });
      }
      notify('顺序已更新');
      await reload();
      useOrgTaxonomyStore.getState().hydrate();
    } catch (e) {
      setTaxonomy((current) => ({ ...current, [kind]: previous }));
      notify(errorText(e));
    } finally {
      setSavingOrder(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto p-4 md:p-6">
      <CenterPageHeader
        title="部门"
        subtitle="部门由区域和领域组成，用在成员归属、首页侧栏和 AI工具Hub 筛选；拖拽列表项即可调整展示顺序。"
      />
      {editable ? null : <ReadOnlyHint />}
      <ErrorBanner message={error} />
      <div className="grid gap-4 xl:grid-cols-2">
        {(['regions', 'domains'] as const).map((kind) => (
          <DictionaryCard
            key={kind}
            kind={kind}
            entries={taxonomy[kind]}
            editable={editable}
            reordering={savingOrder === kind}
            run={run}
            onReorder={(fromIndex, toIndex) => void reorder(kind, fromIndex, toIndex)}
          />
        ))}
      </div>
    </div>
  );
}

function DictionaryCard({
  kind,
  entries,
  editable,
  reordering,
  run,
  onReorder,
}: {
  kind: Kind;
  entries: DictionaryEntry[];
  editable: boolean;
  reordering: boolean;
  run: (action: () => Promise<unknown>, done: string) => Promise<boolean>;
  onReorder: (fromIndex: number, toIndex: number) => void;
}) {
  const meta = KIND_META[kind];
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [drag, setDrag] = useState<DragSession | null>(null);

  const listRef = useRef<HTMLUListElement>(null);
  const rowRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const dragRef = useRef<DragSession | null>(null);
  dragRef.current = drag;

  const canDrag = editable && !editing && !reordering && entries.length > 1;

  const displayedEntries = useMemo(() => {
    if (!drag?.active) return entries;
    return reorderDictionaryEntries(entries, drag.fromIndex, drag.toIndex).next;
  }, [entries, drag]);

  useEffect(() => {
    if (!drag) return;

    const handleMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current) return;
      const deltaY = event.clientY - current.startY;
      const active = current.active || Math.abs(deltaY) >= DRAG_THRESHOLD_PX;
      if (!active) return;

      // 按列表几何位置动态计算目标槽位索引，确保上下拖动实时让位。
      const listEl = listRef.current;
      let nextToIndex = current.toIndex;
      if (listEl) {
        const listRect = listEl.getBoundingClientRect();
        const relativeY = event.clientY - listRect.top;
        const rowHeight = Math.max(1, current.height);
        const clamped = Math.max(0, Math.min(entries.length - 1, Math.floor(relativeY / rowHeight)));
        nextToIndex = clamped;
      }

      setDrag((prev) =>
        prev
          ? {
              ...prev,
              active: true,
              currentY: event.clientY,
              toIndex: nextToIndex,
            }
          : null,
      );
    };

    const finishDrag = (commit: boolean) => {
      const current = dragRef.current;
      setDrag(null);
      if (commit && current?.active && current.fromIndex !== current.toIndex) {
        onReorder(current.fromIndex, current.toIndex);
      }
    };

    const handleUp = () => finishDrag(true);
    const handleCancel = () => finishDrag(false);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finishDrag(false);
    };

    const previousCursor = document.body.style.cursor;
    if (drag.active) document.body.style.cursor = 'grabbing';
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.cursor = previousCursor;
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [Boolean(drag), drag?.active, entries.length, onReorder]);

  const startRowDrag = (event: ReactPointerEvent<HTMLLIElement>, entry: DictionaryEntry, index: number) => {
    if (!canDrag || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, a, select, textarea')) return;
    const rowEl = rowRefs.current.get(entry.id);
    if (!rowEl) return;
    const rect = rowEl.getBoundingClientRect();
    event.preventDefault();
    setDrag({
      entry,
      fromIndex: index,
      toIndex: index,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      initialTop: rect.top,
      startY: event.clientY,
      currentY: event.clientY,
      active: false,
    });
  };

  const add = async () => {
    if (!newId.trim() || !newName.trim()) {
      notify('编号和名称都要填');
      return;
    }
    const ok = await run(() => orgAdminApi.createEntry(kind, { id: newId.trim(), name: newName.trim() }), `已新增${meta.title}「${newName.trim()}」`);
    if (ok) {
      setNewId('');
      setNewName('');
    }
  };

  const rename = async () => {
    if (!editing) return;
    if (!editing.name.trim()) {
      notify('名称不能为空');
      return;
    }
    const ok = await run(() => orgAdminApi.updateEntry(kind, editing.id, { name: editing.name.trim() }), '名称已更新');
    if (ok) setEditing(null);
  };

  const move = (index: number, delta: -1 | 1) => {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= entries.length) return;
    onReorder(index, targetIndex);
  };

  const remove = (entry: DictionaryEntry) => {
    if (!window.confirm(`删除${meta.title}「${entry.name}」？还有成员属于它时不能删除，可以改为停用。`)) return;
    void run(() => orgAdminApi.deleteEntry(kind, entry.id), `已删除${meta.title}「${entry.name}」`);
  };

  const isDraggingActive = Boolean(drag?.active);

  return (
    <section className="rounded-xl border border-zinc-200 bg-white">
      <div className="flex items-baseline justify-between border-b border-zinc-100 px-4 py-3">
        <h3 className="text-[14px] font-semibold text-zinc-900">
          {meta.title}
          <span className="ml-2 text-[12px] font-normal text-zinc-400">{entries.length} 项</span>
        </h3>
        <span className="text-[11px] text-zinc-400">{meta.hint}</span>
      </div>
      <ul
        ref={listRef}
        className={cn(
          'divide-y divide-zinc-50',
          isDraggingActive && 'select-none',
        )}
      >
        {displayedEntries.map((entry, index) => {
          const isPlaceholder = isDraggingActive && drag?.entry.id === entry.id;
          if (isPlaceholder && drag) {
            return (
              <li key={entry.id} aria-hidden="true" className="list-none px-2 py-1">
                {/* 原位 / 目标位露出浅灰虚线凹槽 */}
                <div
                  style={{ height: Math.max(36, drag.height - 8) }}
                  className="flex items-center justify-center rounded-xl border-[1.25px] border-dashed border-zinc-300 bg-zinc-50/90 shadow-[inset_0_1px_2px_rgba(15,23,42,0.04)] transition-all duration-150"
                >
                  <span className="text-[11px] font-medium text-zinc-400">松手放置于此</span>
                </div>
              </li>
            );
          }

          return (
            <li
              key={entry.id}
              ref={(node) => {
                if (node) rowRefs.current.set(entry.id, node);
                else rowRefs.current.delete(entry.id);
              }}
              onPointerDown={(event) => startRowDrag(event, entry, index)}
              className={cn(
                'flex items-center gap-3 px-4 py-2 transition-[opacity,background-color,transform] duration-150',
                !entry.enabled && 'bg-zinc-50/70',
                canDrag && 'cursor-grab hover:bg-zinc-50/60',
                // 其余邻项轻微降透明度拉开前后景深
                isDraggingActive && 'opacity-50',
              )}
            >
              {editable ? (
                <span
                  aria-hidden="true"
                  title={canDrag ? '按住拖拽排序' : undefined}
                  className={cn(
                    'flex w-4 shrink-0 items-center justify-center text-[11px] text-zinc-300 transition-colors',
                    canDrag && 'group-hover:text-zinc-500 hover:text-zinc-500',
                  )}
                >
                  <i className="fa-solid fa-grip-vertical" />
                </span>
              ) : null}
              <span className="w-24 shrink-0 truncate font-mono text-[11px] text-zinc-400">{entry.id}</span>
              {editing?.id === entry.id ? (
                <input
                  className="apple-input h-8 min-w-0 flex-1"
                  value={editing.name}
                  autoFocus
                  onChange={(e) => setEditing({ id: entry.id, name: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void rename();
                    if (e.key === 'Escape') setEditing(null);
                  }}
                />
              ) : (
                <span className={cn('min-w-0 flex-1 truncate text-[13px]', entry.enabled ? 'text-zinc-900' : 'text-zinc-400')}>
                  {entry.name}
                </span>
              )}
              {entry.enabled ? null : <Pill tone="amber">已停用</Pill>}
              {editable ? (
                <span className="flex shrink-0 items-center gap-2.5">
                  {editing?.id === entry.id ? (
                    <>
                      <button type="button" className={btn.link} onClick={() => void rename()}>
                        保存
                      </button>
                      <button type="button" className={btn.link} onClick={() => setEditing(null)}>
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" className={btn.link} title="上移" disabled={index === 0 || reordering} onClick={() => move(index, -1)}>
                        <i className="fa-solid fa-arrow-up" />
                      </button>
                      <button type="button" className={btn.link} title="下移" disabled={index === entries.length - 1 || reordering} onClick={() => move(index, 1)}>
                        <i className="fa-solid fa-arrow-down" />
                      </button>
                      <button type="button" className={btn.link} disabled={reordering} onClick={() => setEditing({ id: entry.id, name: entry.name })}>
                        改名
                      </button>
                      <button
                        type="button"
                        className={btn.link}
                        disabled={reordering}
                        onClick={() =>
                          void run(
                            () => orgAdminApi.updateEntry(kind, entry.id, { enabled: !entry.enabled }),
                            entry.enabled ? `已停用「${entry.name}」` : `已启用「${entry.name}」`,
                          )
                        }
                      >
                        {entry.enabled ? '停用' : '启用'}
                      </button>
                      <button type="button" className={btn.danger} disabled={reordering} onClick={() => remove(entry)}>
                        删除
                      </button>
                    </>
                  )}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>

      {/* 前景浮起层：当前拖拽项微放大 + 多层浮起阴影 */}
      {isDraggingActive && drag ? (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: drag.left,
            top: drag.initialTop + (drag.currentY - drag.startY),
            width: drag.width,
            height: drag.height,
          }}
          className="pointer-events-none z-50 flex scale-[1.02] cursor-grabbing items-center gap-3 rounded-xl bg-white px-4 py-2 ring-1 ring-zinc-900/10 shadow-[0_2px_4px_rgba(15,23,42,0.06),0_10px_24px_-4px_rgba(15,23,42,0.12),0_22px_44px_-12px_rgba(15,23,42,0.18)]"
        >
          <span className="flex w-4 shrink-0 items-center justify-center text-[11px] text-zinc-500">
            <i className="fa-solid fa-grip-vertical" />
          </span>
          <span className="w-24 shrink-0 truncate font-mono text-[11px] text-zinc-400">{drag.entry.id}</span>
          <span className={cn('min-w-0 flex-1 truncate text-[13px] font-medium', drag.entry.enabled ? 'text-zinc-900' : 'text-zinc-400')}>
            {drag.entry.name}
          </span>
          {drag.entry.enabled ? null : <Pill tone="amber">已停用</Pill>}
          <span className="shrink-0 rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-500">
            移动至第 {drag.toIndex + 1} 位
          </span>
        </div>
      ) : null}

      {editable ? (
        <div className="flex items-center gap-2 border-t border-zinc-100 px-4 py-3">
          <input className="apple-input h-8 w-36" value={newId} onChange={(e) => setNewId(e.target.value)} placeholder={meta.idPlaceholder} />
          <input
            className="apple-input h-8 min-w-0 flex-1"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={meta.namePlaceholder}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void add();
            }}
          />
          <button type="button" className={btn.primary} onClick={() => void add()}>
            新增
          </button>
        </div>
      ) : null}
    </section>
  );
}
