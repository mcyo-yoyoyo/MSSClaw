/**
 * [INPUT]: 读取版本、运行事件，并复用 Markdown 展示组件。
 * [OUTPUT]: 提交任务、恢复进度、取消运行并展示结果。
 * [POS]: Skill 调用抽屉中的脚本和 Agent 执行面板。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useEffect, useState } from 'react';
import { CaseMarkdown } from '@/features/ai-brief/CaseMarkdown';
import { getApiBase } from '@/api/client';
import {
  cancelSkillRun, createSkillRun, downloadSkillArtifact, getSkillRun, getSkillRunEvents, RunRequestError,
} from '@/api/skillRuns';
import type { PrototypeSkillSeed } from '@/domain/prototype/types';
import type { SkillRun, SkillRunEvent } from '@/domain/skillRun';

const statusLabels: Record<SkillRun['status'], string> = {
  queued: '排队中', running: '执行中', succeeded: '已完成', failed: '失败', cancelled: '已取消', timeout: '超时',
};
const agentFileTypes = '.txt,.md,.csv,.json,.xlsx,.pdf,.docx,.pptx,.png,.jpg,.jpeg';
const stepLabels: Record<string, string> = { prepare: '准备文件', execute: '执行任务', artifacts: '保存产物' };
const buttonStyle = 'rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm hover:bg-zinc-50 disabled:opacity-50';
const isActive = (run: SkillRun) => run.status === 'queued' || run.status === 'running';
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

function stored(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function remember(key: string, value: string | null) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* 浏览器禁用存储时可继续当前运行。 */ }
}

function eventText({ type, payload }: SkillRunEvent) {
  const name = String(payload.name ?? '');
  const label = String(payload.label || stepLabels[name] || name);
  if (type === 'step_start') return `开始：${label}`;
  if (type === 'step_end') return `完成：${label}`;
  if (type === 'artifact') return `生成文件：${name}`;
  if (type === 'error') return String(payload.message ?? '');
  if (type === 'log') return [payload.stdout, payload.stderr].filter(Boolean).join('\n');
  return '';
}

type RunVersion = { version: string; mode: 'script' | 'agent' };

export function SkillRunPanel({ skill, memberId, onFallback }: {
  skill: PrototypeSkillSeed; memberId: string; onFallback: (message: string) => void;
}) {
  const scope = 'mssclaw:skill-run:' + JSON.stringify([getApiBase(), memberId, skill.id]);
  const versions: RunVersion[] = [];
  const history = skill.versions ?? [];
  const current = { ...skill, status: history.find(row => row.version === skill.version)?.status };
  for (const row of [current, ...history.filter(row => row.status === 'active')]) {
    if (row.status === 'retired') continue;
    if (!row.packageBlob?.id || (row.executionMode !== 'agent' && row.executionMode !== 'script')) continue;
    if (!versions.some((v) => v.version === row.version)) {
      versions.push({ version: row.version, mode: row.executionMode });
    }
  }
  const versionKey = scope + ':selected:' + skill.version;
  const [selected, setSelected] = useState(() => stored(versionKey));
  const version = versions.find((v) => v.version === selected) ?? versions[0];
  if (!version) return <p role="alert" className="p-4">此 Skill 缺少可运行的版本。</p>;
  return (
    <section className="min-h-0 flex-1 overflow-auto p-4 text-sm" aria-label="Skill 运行">
      <h2 className="mb-3 text-lg font-semibold">{skill.nameZh || skill.name}</h2>
      <label className="flex items-center gap-2 text-zinc-600">运行版本
        <select className="rounded-lg border border-zinc-200 bg-white px-2 py-1" value={version.version} onChange={(event) => {
          remember(versionKey, event.target.value);
          setSelected(event.target.value);
        }}>
          {versions.map((item) => <option key={item.version}>{item.version}</option>)}
        </select>
      </label>
      <RunForm key={version.version} skillId={skill.id} version={version} storageKey={scope + ':run:' + version.version}
        onFallback={version.version === skill.version ? onFallback : undefined} />
    </section>
  );
}

function RunForm({ skillId, version, storageKey, onFallback }: {
  skillId: string; version: RunVersion; storageKey: string; onFallback?: (message: string) => void;
}) {
  const agent = version.mode === 'agent';
  const [files, setFiles] = useState<File[]>([]);
  const [task, setTask] = useState('');
  const [runId, setRunId] = useState(() => stored(storageKey));
  const [run, setRun] = useState<SkillRun | null>(null);
  const [events, setEvents] = useState<SkillRunEvent[]>([]);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = run !== null && isActive(run);
  const locked = busy || active || Boolean(runId && !run);

  useEffect(() => {
    if (!runId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let after = 0;
    const poll = async () => {
      try {
        const current = await getSkillRun(runId);
        if (disposed) return;
        if (current.skillId !== skillId || current.skillVersion !== version.version) {
          throw new RunRequestError(404, '该版本的运行记录不存在。');
        }
        setRun(current);
        const next = await getSkillRunEvents(runId, after);
        if (disposed) return;
        if (next.length) {
          after = next[next.length - 1]!.seq;
          setEvents((previous) => [...previous.filter((e) => e.seq < next[0]!.seq), ...next]);
        }
        setPollError('');
        if (isActive(current) || next.length === 200) timer = setTimeout(poll, next.length === 200 ? 0 : 1000);
      } catch (cause) {
        if (disposed) return;
        if (cause instanceof RunRequestError && cause.status === 404) {
          remember(storageKey, null);
          setRunId(null);
          setRun(null);
          setEvents([]);
        } else {
          setPollError(errorText(cause));
          timer = setTimeout(poll, 3000);
        }
      }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [runId, skillId, storageKey, version.version]);

  const start = async () => {
    if (locked) return;
    setBusy(true);
    setError('');
    try {
      if (files.length > 20 || files.some((file) => file.size > 20 * 1024 * 1024)) {
        throw new Error('最多上传 20 个文件，每个文件最大 20 MiB。');
      }
      const result = await createSkillRun(skillId, version.version, files, agent ? task.trim() : undefined);
      if (result.fallback) {
        if (onFallback && !agent) onFallback(result.message);
        else setError(result.message);
      } else {
        remember(storageKey, result.run.id);
        setRunId(result.run.id);
        setEvents([]);
        setRun(result.run);
        setPollError('');
      }
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  };

  return (
    <div className="mt-4 space-y-4">
      {agent && <label className="block font-medium">任务描述
        <textarea className="mt-1 w-full rounded-xl border border-zinc-200 p-3 font-normal" rows={3}
          maxLength={8000} disabled={locked} value={task} onChange={(event) => setTask(event.target.value)}
          placeholder="描述希望这个 Skill 完成的任务" />
      </label>}
      <label className="block font-medium">输入文件
        <input type="file" multiple accept={agent ? agentFileTypes : undefined} disabled={locked}
          className="mt-1 block w-full rounded-xl border border-dashed border-zinc-300 p-2 font-normal"
          onChange={(event) => setFiles(Array.from(event.target.files ?? []))} />
      </label>
      {active && run ? <button type="button" className={buttonStyle} disabled={busy} onClick={async () => {
        setBusy(true);
        setError('');
        try { setRun(await cancelSkillRun(run.id)); }
        catch (cause) { setError(errorText(cause)); }
        finally { setBusy(false); }
      }}>取消运行</button> : <button type="button" className="rounded-xl bg-zinc-900 px-4 py-2 text-white disabled:opacity-50"
        disabled={locked || (agent && !task.trim())} onClick={() => void start()}>
        {busy ? '正在提交…' : run ? '再次运行' : '运行'}
      </button>}
      {error && <p role="alert" className="text-red-600">{error}</p>}
      {pollError && <p role="status" className="text-amber-700">读取进度失败，正在重试。{pollError}</p>}
      {run && <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-3">
        <div className="flex justify-between"><h3 className="font-medium">执行进度</h3><span role="status">{statusLabels[run.status]}</span></div>
        {run.task && <p className="whitespace-pre-wrap break-words text-zinc-700">{run.task}</p>}
        <ol className="space-y-1 text-xs text-zinc-600">{events.map((event) => {
          const text = eventText(event);
          return text && <li key={event.seq} className="max-h-36 overflow-auto whitespace-pre-wrap break-words">{text}</li>;
        })}</ol>
        {run.error && <p role="alert" className="text-red-600">{run.error}</p>}
        {run.status === 'succeeded' && run.answer && (
          <section aria-label="运行结果" className="min-w-0 overflow-x-auto border-t pt-3">
            <CaseMarkdown markdown={run.answer} loadRemoteImages={false} />
          </section>
        )}
        {run.status === 'succeeded' && run.artifacts.map((artifact) => <button key={artifact.id} type="button"
          className={buttonStyle} onClick={() => void downloadSkillArtifact(run.id, artifact.id, artifact.name).catch((cause) => setError(errorText(cause)))}>
          下载 {artifact.name}
        </button>)}
      </div>}
    </div>
  );
}
