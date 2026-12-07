/**
 * [INPUT]: 读取已领取的 SkillRun、固定版本资源包和成员输入。
 * [OUTPUT]: 保存真实步骤、最终正文及成员私有产物。
 * [POS]: 领取任务的 Worker 选择预装工具或独占容器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { chmod, lstat, mkdir, readFile, readdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, extname, join } from 'path';
import { Logger } from '@nestjs/common';
import type { SkillRun } from '@prisma/client';
import { BlobStoreService } from '../persistence/blob-store.service';
import { SkillRunService } from './skill-run.service';
import { blobBytes } from '../persistence/read-blob';
import { resolveWorkspaceModel } from '../executions/workspace-model';
import { runAgentSkill } from './agent-harness';
import { extractPackage, validateAgentPackage, validatePackage, nativeInputError, requireNativeScriptTool, writePackageFiles, sandboxImage, unpackZip, MAX_PACKAGE_BYTES } from './package';
import type { SkillDriver, SandboxOptions } from './sandbox-driver';
import { runNativeTableTool } from './native-table-task';

// 私有父目录防止宿主上的其他账号接触输入。固定路径供过期租约回收。
async function runDirectory(id: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('invalid_run_id');
  const uid = process.getuid?.();
  const dir = join(tmpdir(), `mssclaw-skills-${uid ?? 'worker'}`);
  await mkdir(dir, { mode: 0o700, recursive: true });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077) !== 0))) {
    throw new Error('unsafe_worker_directory');
  }
  return join(dir, id);
}
export async function cleanRunDirectory(id: string) {
  await rm(await runDirectory(id), { recursive: true, force: true });
}
function outputMatcher(pattern: string) {
  return new RegExp('^' + pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$');
}
export class SkillWorker {
  private readonly logger = new Logger(SkillWorker.name);

  constructor(private readonly runs: SkillRunService, private readonly blobs: BlobStoreService, private readonly driver: SkillDriver, private readonly workerId: string) {}

  async execute(run: SkillRun, shutdown?: AbortSignal) {
    let root: string | undefined;
    const uploads: { id: string; deleteToken: string }[] = [];
    let commitUncertain = false;
    const abort = new AbortController();
    const isAgent = run.executionMode === 'agent';
    const sandboxDriver = 'native' in this.driver ? undefined : this.driver;
    const local = sandboxDriver && process.env.SKILL_SANDBOX_DRIVER === 'local';
    const nativeInputs = new Map<string, Buffer>();
    let timedOut = false;
    let deadline: NodeJS.Timeout | undefined;
    const startDeadline = (seconds: number) => {
      deadline = setTimeout(() => { timedOut = true; abort.abort(); }, seconds * 1000);
    };
    const stop = () => abort.abort();
    shutdown?.addEventListener('abort', stop, { once: true });
    let heartbeatBusy = false;
    const timer = setInterval(() => {
      if (heartbeatBusy) return;
      heartbeatBusy = true;
      void this.runs.heartbeat(run.id, this.workerId).then((current) => { if (current.cancelRequested) stop(); }).catch(stop).finally(() => { heartbeatBusy = false; });
    }, 1000);
    const step = async <T>(name: string, operation: () => Promise<T>) => {
      if (abort.signal.aborted) throw new Error('cancelled');
      await this.runs.event(run.id, 'step_start', { name });
      const result = await operation();
      await this.runs.event(run.id, 'step_end', { name });
      return result;
    };
    try {
      if (shutdown?.aborted || run.cancelRequested) throw new Error('cancelled');
      const directory = await runDirectory(run.id);
      await mkdir(directory, { mode: 0o700 });
      root = directory;

      const mounts = { skill: join(root, 'skill'), input: join(root, 'input'), output: join(root, 'output') };
      for (const path of sandboxDriver ? Object.values(mounts) : [mounts.output]) await mkdir(path, { mode: 0o755 });
      if (local) await chmod(mounts.output, 0o777);
      if (isAgent) {
        const configured = Number(process.env.SKILL_AGENT_TIMEOUT_SEC || 180);
        const seconds = Number.isInteger(configured) && configured >= 1 && configured <= 1800 ? configured : 180;
        startDeadline(seconds);
      }
      const prepared = await step('prepare', async () => {
        const reference = run.packageBlob as { id: string };
        const pkg = await blobBytes(this.blobs, reference.id);
        let prepared;
        if (isAgent) {
          if (sandboxDriver && !sandboxDriver.withSession) throw new Error('agent_requires_container');
          const { files, manifest, name, instructions } = validateAgentPackage(pkg.bytes);
          if (sandboxDriver) await writePackageFiles(files, join(mounts.skill, name));
          prepared = { mode: 'agent' as const, name, instructions, manifest };
        } else {
          const manifest = sandboxDriver ? await extractPackage(pkg.bytes, mounts.skill) : validatePackage(pkg.bytes).manifest;
          if (!sandboxDriver) requireNativeScriptTool(manifest.nativeTool);
          const platform = !sandboxDriver || local ? process.platform : 'linux';
          if (!manifest.platforms.some((p) => p === platform)) throw new Error('platform_not_supported');
          prepared = { mode: 'script' as const, manifest };
        }
        const ids = run.inputBlobIds as string[];
        if (ids.length > prepared.manifest.inputs.maxCount) throw new Error('too_many_inputs');
        for (const [index, id] of ids.entries()) {
          abort.signal.throwIfAborted();
          const blob = await blobBytes(this.blobs, id);
          const name = basename(blob.meta.name);
          const extension = extname(name).toLowerCase();
          const error = !sandboxDriver && nativeInputError(prepared.mode, extension, blob.bytes.length);
          if (error) throw new Error(error);
          if (!prepared.manifest.inputs.extensions.includes(extension)) throw new Error('input_extension_not_allowed');
          const inputName = `${index}-${name}`;
          if (sandboxDriver) await writeFile(join(mounts.input, inputName), blob.bytes, { mode: 0o644 });
          else nativeInputs.set(inputName, blob.bytes);
        }
        return prepared;
      });
      const sandbox: SandboxOptions = {
        image: sandboxImage(), runId: run.id, workdirMounts: mounts, command: [],
        env: { MSSCLAW_INPUT_DIR: local ? mounts.input : '/input', MSSCLAW_OUTPUT_DIR: local ? mounts.output : '/output', LANG: 'C.UTF-8', TZ: 'UTC' },
        timeoutSec: 180, memoryMb: 512, cpus: 1, networkPolicy: 'none', signal: abort.signal,
      };
      let answer: string | undefined;
      if (prepared.mode === 'agent') {
        const model = await resolveWorkspaceModel(this.runs.prisma);
        if (!model) throw new Error('agent_model_not_configured');
        const options = {
          runId: run.id, name: prepared.name, task: run.task, model, signal: abort.signal,
          onToolEvent: (type: string, payload: { name: string; label: string }) => this.runs.event(run.id, type, payload),
        };
        answer = await step('execute', () => sandboxDriver
          ? sandboxDriver.withSession!(sandbox, session => runAgentSkill({ ...options, session }))
          : runAgentSkill({ ...options, native: { instructions: prepared.instructions, inputs: nativeInputs, outputDir: mounts.output } }));
      } else if (!sandboxDriver) {
        startDeadline(prepared.manifest.timeoutSec);
        await step('execute', async () => {
          if (nativeInputs.size !== 1) throw new Error('Excel 汇总需要上传一个 .xlsx 文件。');
          const [input] = nativeInputs.values();
          const result = await runNativeTableTool('excel-summary', input, abort.signal);
          abort.signal.throwIfAborted();
          await writeFile(join(mounts.output, 'summary.xlsx'), result.workbook);
          await writeFile(join(mounts.output, 'summary.md'), result.markdown);
        });
      } else {
        const { manifest } = prepared;
        const result = await step('execute', () => sandboxDriver.run({
          ...sandbox, timeoutSec: manifest.timeoutSec, memoryMb: manifest.memoryMb,
          outputPatterns: manifest.outputs.map(({ pattern }) => outputMatcher(pattern)),
          command: [manifest.runtime, local ? join(mounts.skill, manifest.entry) : `/skill/${manifest.entry}`],
        }));
        await this.runs.event(run.id, 'log', { stdout: result.stdout, stderr: result.stderr });
        if (result.timedOut) { await this.runs.finish(run.id, 'timeout', 'timeout', undefined, this.workerId); return; }
        if (result.exitCode !== 0) throw new Error(`script_exit_${result.exitCode}`);
      }
      const artifacts = await step('artifacts', async () => {
        const names = await readdir(mounts.output);
        if (names.length > 100) throw new Error('too_many_artifacts');
        let totalBytes = 0;
        const results: { id: string; name: string; mimeType: string; size: number }[] = [];
        for (const expected of prepared.manifest.outputs) {
          const regex = outputMatcher(expected.pattern);
          const matches = names.filter((name) => regex.test(name));
          if (!matches.length && prepared.mode === 'script') throw new Error(`artifact_missing:${expected.pattern}`);
          for (const name of matches) {
            if (results.some((a) => a.name === name)) continue;
            abort.signal.throwIfAborted();
            const path = join(mounts.output, name), stat = await lstat(path);
            if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 20 * 1024 * 1024) throw new Error('invalid_artifact');
            totalBytes += stat.size;
            if (totalBytes > MAX_PACKAGE_BYTES) throw new Error('artifacts_too_large');
            const bytes = await readFile(path);
            const extensions: Record<string, string[]> = { 'text/markdown': ['.md'], 'text/plain': ['.txt'], 'application/json': ['.json'], 'image/png': ['.png'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] };
            if (!extensions[expected.mime].includes(extname(name))) throw new Error('artifact_mime_mismatch');
            if (expected.mime === 'image/png' && bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('artifact_mime_mismatch');
            if (name.endsWith('.xlsx')) {
              const workbook = unpackZip(bytes);
              if (!workbook.has('[Content_Types].xml') || !workbook.has('xl/workbook.xml')) throw new Error('artifact_mime_mismatch');
            }
            if (expected.mime.startsWith('text/')) {
              new TextDecoder('utf-8', { fatal: true }).decode(bytes);
              if (bytes.includes(0)) throw new Error('artifact_mime_mismatch');
            }
            if (expected.mime === 'application/json') JSON.parse(bytes.toString('utf8'));
            const blob = await this.blobs.putBase64({ name, mimeType: expected.mime, dataBase64: bytes.toString('base64'), privateOwner: run.memberId });
            uploads.push({ id: blob.id, deleteToken: blob.deleteToken });
            results.push({ id: blob.id, name, mimeType: blob.mimeType, size: blob.size });
            await this.runs.event(run.id, 'artifact', { name, id: blob.id });
          }
        }
        return results;
      });
      abort.signal.throwIfAborted();
      commitUncertain = true;
      const status = await this.runs.finish(run.id, 'succeeded', undefined, artifacts, this.workerId, false, answer);
      commitUncertain = false;
      if (status === 'succeeded') uploads.length = 0;
    } catch (error) {
      let message = error instanceof Error ? error.message.slice(0, 500) : 'worker_failed';
      if (timedOut) message = isAgent ? 'agent_timeout' : 'timeout';
      if (!sandboxDriver && message === 'agent_tool_not_available') message = '此 Skill 请求了原生 Worker 未提供的工具。请使用已部署的工具改写该步骤。';
      await this.runs.event(run.id, 'error', { message });
      await this.runs.finish(run.id, timedOut ? 'timeout' : abort.signal.aborted ? 'cancelled' : 'failed', message, undefined, this.workerId);
    } finally {
      clearTimeout(deadline);
      clearInterval(timer); shutdown?.removeEventListener('abort', stop);
      if (root) await rm(root, { recursive: true, force: true });
      if (uploads.length) await this.discardUnpublished(run, uploads, commitUncertain);
    }
  }

  private async discardUnpublished(run: SkillRun, uploads: { id: string; deleteToken: string }[], commitUncertain: boolean) {
    let retained = new Set<string>();
    if (commitUncertain) {
      // COMMIT 后连接可能断开。先核对已发布清单，再回收本次上传。
      const saved = await this.runs.owned(run.id, run.memberId).catch(() => null);
      if (!saved || saved.status === 'running') {
        this.logger.warn(`运行 ${run.id} 的提交结果待核对，保留已上传文件`);
        return;
      }
      if (Array.isArray(saved.artifacts)) {
        retained = new Set(saved.artifacts.flatMap((file) =>
          file && typeof file === 'object' && 'id' in file && typeof file.id === 'string' ? [file.id] : []));
      }
    }
    for (const blob of uploads) {
      if (!retained.has(blob.id)) {
        await this.blobs.delete(blob.id, blob.deleteToken).catch(() => this.logger.warn(`未能回收运行产物 ${blob.id}`));
      }
    }
  }

}
