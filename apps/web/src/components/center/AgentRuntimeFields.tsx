/**
 * [INPUT]: 读取 Agent 草稿、Skill 目录和成熟度选项。
 * [OUTPUT]: 提供 AgentRuntimeFields 编辑运行参数、入口与挂载 Skill。
 * [POS]: 供 AgentEditorModal 配置执行行为和适配环境。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import type { PrototypeAgentSeed } from '@/domain/prototype/types';
import { FormField, FormInput, FormSelect, FormTextarea } from './CenterFormFields';
import { AGENT_PLATFORM_PRESETS } from '@/domain/agentHubFilters';
import { useMarketplaceStore } from '@/stores/marketplaceStore';
import { cn } from '@/lib/utils';
import { useAppViewStore } from '@/stores/appViewStore';
import { skillDisplayName } from '@/domain/skillDisplay';
import {
  AGENT_LIFECYCLE_OPTIONS,
  resolveAgentLifecycle,
  type AgentLifecycleStatus,
} from '@/domain/agentLifecycle';

/** 多行文本 → 草稿数组：保存时再统一去空白，避免输入回车后空行被立即吞掉。 */
function splitLines(value: string): string[] {
  return value.split('\n');
}

export function AgentRuntimeFields({ form, setForm, onClose }: {
  form: PrototypeAgentSeed;
  setForm: Dispatch<SetStateAction<PrototypeAgentSeed>>;
  onClose: () => void;
}) {
  const skills = useMarketplaceStore((s) => s.skills);
  const setAppView = useAppViewStore((s) => s.setAppView);
  const [skillQuery, setSkillQuery] = useState('');
  const [onlyPublishedSkills, setOnlyPublishedSkills] = useState(false);
  /** 与「配置Skill」共用 marketplaceStore.skills，实时同步 */
  const mountableSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    let list = skills.slice();
    if (onlyPublishedSkills) list = list.filter((s) => s.published);
    if (q) {
      list = list.filter((s) => {
        const blob = [
          skillDisplayName(s),
          s.name,
          s.nameEn,
          s.command,
          s.descZh,
          s.desc,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return blob.includes(q);
      });
    }
    const selected = new Set(form.skillIds);
    list.sort((a, b) => {
      const aSel = selected.has(a.id) ? 0 : 1;
      const bSel = selected.has(b.id) ? 0 : 1;
      if (aSel !== bSel) return aSel - bSel;
      if (Boolean(a.published) !== Boolean(b.published)) return a.published ? -1 : 1;
      return skillDisplayName(a).localeCompare(skillDisplayName(b), 'zh-CN');
    });
    return list;
  }, [skills, skillQuery, onlyPublishedSkills, form.skillIds]);

  const missingMountedIds = useMemo(
    () => form.skillIds.filter((id) => !skills.some((s) => s.id === id)),
    [form.skillIds, skills],
  );

  const toggleSkill = (skillId: string) => {
    setForm((f) => {
      const nextIds = f.skillIds.includes(skillId)
        ? f.skillIds.filter((id) => id !== skillId)
        : [...f.skillIds, skillId];
      const primarySkillId =
        f.primarySkillId && nextIds.includes(f.primarySkillId)
          ? f.primarySkillId
          : nextIds[0];
      return { ...f, skillIds: nextIds, primarySkillId };
    });
  };

  return (
    <>
      <FormField label="Persona（人设）" hint="对话执行时注入的角色与约束">
        <FormTextarea
          rows={4}
          className="font-mono text-[12px]"
          placeholder="角色定位、默认 Skill、输出结构与边界…"
          value={form.systemPrompt ?? ''}
          onChange={(e) => setForm({ ...form, systemPrompt: e.target.value })}
        />
      </FormField>
      <FormField
        label="演示任务（调用时自动发送）"
        hint="建议包含 @专家名 与主 Skill 的 /指令"
      >
        <FormTextarea
          rows={3}
          className="font-mono text-[12px]"
          placeholder={`@${form.name || 'Agent名'} /技能指令 请基于演示样例…`}
          value={form.demoPrompt ?? ''}
          onChange={(e) => setForm({ ...form, demoPrompt: e.target.value })}
        />
      </FormField>
      <FormField
        label="适配平台（每行一个）"
        hint={`用于详情页运行环境信息；建议：${AGENT_PLATFORM_PRESETS.join('、')}`}
      >
        <FormTextarea
          rows={3}
          value={(form.environment?.platforms ?? []).join('\n')}
          onChange={(e) =>
            setForm({
              ...form,
              environment: { ...form.environment, platforms: splitLines(e.target.value) },
            })
          }
        />
      </FormField>
      <FormField label="适配流程" hint="填写此 Agent 适用的业务流程，支持换行">
        <FormTextarea
          rows={3}
          placeholder="如：需求收集 → 方案生成 → 人工审核"
          value={form.environment?.adaptationProcess ?? ''}
          onChange={(e) => setForm({ ...form, environment: { ...form.environment, adaptationProcess: e.target.value } })}
        />
      </FormField>
      <FormField label="编排计划（每行一步）" hint="多 Skill 编排步骤；留空则用主 Skill 计划">
        <FormTextarea
          rows={4}
          className="font-mono text-[12px]"
          placeholder={'挂载主 Skill\n执行辅助 Skill\n汇总行动建议'}
          value={(form.planSteps ?? []).join('\n')}
          onChange={(e) =>
            setForm({
              ...form,
              planSteps: e.target.value.split('\n'),
            })
          }
        />
      </FormField>
      <details className="rounded-xl border border-zinc-200 bg-zinc-50/60 px-3 py-2.5">
        <summary className="cursor-pointer text-[12px] font-semibold text-zinc-700">
          详情页 · 运行环境与入口
        </summary>
        <div className="mt-3 space-y-3">
          <FormField label="使用方式（每行一个）" hint="如平台在线使用、员工助手导入、本地执行包">
            <FormTextarea
              rows={3}
              value={(form.environment?.usageModes ?? []).join('\n')}
              onChange={(e) =>
                setForm({
                  ...form,
                  environment: { ...form.environment, usageModes: splitLines(e.target.value) },
                })
              }
            />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="是否需要代码能力">
              <FormSelect
                value={
                  form.environment?.requiresCode === undefined
                    ? ''
                    : form.environment.requiresCode
                      ? 'yes'
                      : 'no'
                }
                onChange={(e) =>
                  setForm({
                    ...form,
                    environment: {
                      ...form.environment,
                      requiresCode:
                        e.target.value === '' ? undefined : e.target.value === 'yes',
                    },
                  })
                }
              >
                <option value="">— 未配置 —</option>
                <option value="no">不需要</option>
                <option value="yes">需要</option>
              </FormSelect>
            </FormField>
            <FormField label="是否支持员工助手导入">
              <FormSelect
                value={
                  form.environment?.supportsAssistantImport === undefined
                    ? ''
                    : form.environment.supportsAssistantImport
                      ? 'yes'
                      : 'no'
                }
                onChange={(e) =>
                  setForm({
                    ...form,
                    environment: {
                      ...form.environment,
                      supportsAssistantImport:
                        e.target.value === '' ? undefined : e.target.value === 'yes',
                    },
                  })
                }
              >
                <option value="">— 未配置 —</option>
                <option value="yes">支持</option>
                <option value="no">暂不支持</option>
              </FormSelect>
            </FormField>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="环境要求（每行一条）">
              <FormTextarea
                rows={3}
                value={(form.environment?.requirements ?? []).join('\n')}
                onChange={(e) =>
                  setForm({
                    ...form,
                    environment: {
                      ...form.environment,
                      requirements: splitLines(e.target.value),
                    },
                  })
                }
              />
            </FormField>
            <FormField label="配置要求（每行一条）">
              <FormTextarea
                rows={3}
                value={(form.environment?.configuration ?? []).join('\n')}
                onChange={(e) =>
                  setForm({
                    ...form,
                    environment: {
                      ...form.environment,
                      configuration: splitLines(e.target.value),
                    },
                  })
                }
              />
            </FormField>
          </div>
          <FormField label="安装命令" hint="配置后详情右侧可一键复制">
            <FormInput
              className="font-mono text-[12px]"
              value={form.installCommand ?? ''}
              placeholder="npm install ..."
              onChange={(e) => setForm({ ...form, installCommand: e.target.value })}
            />
          </FormField>
          <FormField label="反馈入口" hint="留空时详情页复制反馈模板；配置后打开该链接">
            <FormInput
              value={form.feedbackUrl ?? ''}
              placeholder="https://"
              onChange={(e) => setForm({ ...form, feedbackUrl: e.target.value })}
            />
          </FormField>
        </div>
      </details>
      <FormField
        label="成熟度状态"
        hint="决定详情页的使用入口：可运行时显示「立即体验」，建设中时优先显示「查看 Demo」。"
      >
        <FormSelect
          value={resolveAgentLifecycle(form)}
          onChange={(e) =>
            setForm({ ...form, lifecycleStatus: e.target.value as AgentLifecycleStatus })
          }
        >
          {AGENT_LIFECYCLE_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label} — {opt.hint}
            </option>
          ))}
        </FormSelect>
      </FormField>
      <FormField
        label="Demo 入口"
        hint="建设中 Agent 的主按钮「查看 Demo」指向该链接；留空则降级为方案文档"
      >
        <FormInput
          value={form.demoUrl ?? ''}
          placeholder="https://"
          onChange={(e) => setForm({ ...form, demoUrl: e.target.value })}
        />
      </FormField>
      <FormField
        label="方案文档入口"
        hint="解决方案 PPT / Word 链接；无 Demo 时作为主按钮兜底"
      >
        <FormInput
          value={form.solutionDocUrl ?? ''}
          placeholder="https://"
          onChange={(e) => setForm({ ...form, solutionDocUrl: e.target.value })}
        />
      </FormField>
      <FormField
        label="挂载 Skill"
        hint={`实时读取「配置Skill」目录（共 ${skills.length} 个）；勾选后可编排，主 Skill 决定默认 /指令`}
      >
        <div className="mt-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={skillQuery}
              onChange={(e) => setSkillQuery(e.target.value)}
              placeholder="搜索 Skill 名称 / 指令…"
              className="min-w-[160px] flex-1 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-[12px] text-zinc-800"
            />
            <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-zinc-600">
              <input
                type="checkbox"
                className="accent-claw-600"
                checked={onlyPublishedSkills}
                onChange={(e) => setOnlyPublishedSkills(e.target.checked)}
              />
              仅可调用
            </label>
            <button
              type="button"
              onClick={() => {
                onClose();
                setAppView('skills');
              }}
              className="shrink-0 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50"
            >
              去配置 Skill
            </button>
          </div>
          {missingMountedIds.length ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
              已挂载但目录中不存在：{missingMountedIds.join('、')}（可能已在配置 Skill
              中删除，请取消勾选或重建）
            </p>
          ) : null}
          <div className="max-h-56 overflow-y-auto rounded-xl border border-black/8 p-2">
            {mountableSkills.length ? (
              mountableSkills.map((s) => {
                const selected = form.skillIds.includes(s.id);
                const isPrimary = form.primarySkillId === s.id;
                return (
                  <label
                    key={s.id}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 border-b border-black/[0.04] py-1.5 last:border-0',
                      selected && 'bg-zinc-50/80',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="accent-claw-600"
                      checked={selected}
                      onChange={() => toggleSkill(s.id)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-zinc-800">
                        {skillDisplayName(s)}
                      </span>
                      <span className="mono block truncate text-[10px] text-claw-600">
                        {s.command}
                      </span>
                    </span>
                    <span
                      className={cn(
                        'shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold',
                        s.published
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-zinc-100 text-zinc-500',
                      )}
                    >
                      {s.published ? '可调用' : '已沉淀'}
                    </span>
                    {isPrimary ? (
                      <span className="shrink-0 rounded bg-sky-50 px-1.5 py-0.5 text-[9px] font-semibold text-sky-700">
                        主
                      </span>
                    ) : selected ? (
                      <button
                        type="button"
                        className="shrink-0 text-[9px] text-zinc-400 hover:text-sky-700"
                        onClick={(e) => {
                          e.preventDefault();
                          setForm({ ...form, primarySkillId: s.id });
                        }}
                      >
                        设为主
                      </button>
                    ) : null}
                  </label>
                );
              })
            ) : (
              <div className="space-y-2 p-3 text-center">
                <p className="text-[12px] text-[#86868b]">
                  {skills.length
                    ? '无匹配的 Skill，请调整搜索条件'
                    : '配置 Skill 目录为空，请先创建 Skill'}
                </p>
                {!skills.length ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      setAppView('skills');
                    }}
                    className="rounded-lg bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-white"
                  >
                    打开配置 Skill
                  </button>
                ) : null}
              </div>
            )}
          </div>
          {form.skillIds.length ? (
            <p className="text-[10px] text-zinc-400">
              已挂载 {form.skillIds.length} 个
              {form.primarySkillId
                ? ` · 主 Skill：${
                    skillDisplayName(
                      skills.find((s) => s.id === form.primarySkillId) ?? {
                        id: form.primarySkillId,
                        name: form.primarySkillId,
                        command: '',
                      },
                    )
                  }`
                : ''}
            </p>
          ) : null}
        </div>
      </FormField>
    </>
  );
}
