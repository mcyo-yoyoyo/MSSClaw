/**
 * [INPUT]: 接收任务挂载、镜像、命令和取消信号。
 * [OUTPUT]: 选择原生工具或容器。容器支持脚本和多轮命令。
 * [POS]: Worker 在执行前区分预装工具与通用命令能力。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { join } from 'path';
import { writeFile } from 'fs/promises';
import { spawn } from 'child_process';

export interface SandboxOptions {
  image: string;
  runId: string;
  workdirMounts: { skill: string; input: string; output: string };
  command: string[];
  env: Record<string, string>;
  timeoutSec: number;
  memoryMb: number;
  outputPatterns?: RegExp[];
  cpus: number;
  networkPolicy: 'none';
  signal: AbortSignal;
}
export interface SandboxResult { exitCode: number; stdout: string; stderr: string; timedOut: boolean }
export interface SandboxSession {
  execute(args: string[]): Promise<SandboxResult>;
}
export interface SandboxDriver {
  withSession?<T>(options: SandboxOptions, use: (session: SandboxSession) => Promise<T>): Promise<T>;
  run(options: SandboxOptions): Promise<SandboxResult>;
  cleanup?(runId: string): Promise<void>;
}
const ENV_KEYS = new Set(['MSSCLAW_INPUT_DIR', 'MSSCLAW_OUTPUT_DIR', 'LANG', 'TZ']);
function safeEnv(env: Record<string, string>) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => ENV_KEYS.has(key)));
}
export function dockerArgs(o: SandboxOptions, name: string): string[] {
  return ['run', '--detach', '--rm', '--pull=never', '--name', name, '--log-driver', 'none', '--network', 'none', '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
    '--user', '10001:10001', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '128',
    '--memory', `${o.memoryMb}m`, '--cpus', String(o.cpus), '--workdir', '/skill',
    '--tmpfs', '/output:rw,noexec,nosuid,size=100m,nr_inodes=256,mode=0777',
    ...Object.entries(o.workdirMounts).filter(([key]) => key !== 'output').flatMap(([key, path]) => ['--mount', `type=bind,src=${path},dst=/${key},readonly`]),
    ...Object.entries(safeEnv(o.env)).flatMap(([key, value]) => ['--env', `${key}=${value}`]), o.image, ...o.command];
}
function cliCommand(cli: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(cli, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 2048) stderr += chunk.toString(); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('sandbox_cleanup_timeout')); }, 10000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (code) => { clearTimeout(timer); code === 0 || (args[0] === 'rm' && /no such container|no container with (?:name|ID)/i.test(stderr)) ? resolve() : reject(new Error('sandbox_cleanup_failed')); });
  });
}
async function execute(cli: string, args: string[], o: SandboxOptions, dockerName?: string, maxBytes = 65536): Promise<SandboxResult> {
  if (o.signal.aborted) throw new Error('cancelled');
  return new Promise((resolve, reject) => {
    const child = spawn(cli, args, { cwd: o.workdirMounts.skill, env: dockerName ? process.env : { PATH: process.env.PATH, ...safeEnv(o.env) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', remaining = maxBytes, timedOut = false;
    let stopping: Promise<void> | undefined;
    const stop = () => {
      stopping ??= (async () => {
        if (dockerName) {
          await cliCommand(cli, ['kill', dockerName]).catch(() => undefined);
          await cliCommand(cli, ['rm', '-f', dockerName]);
        }
        child.kill('SIGKILL');
      })();
      void stopping.catch(reject);
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, o.timeoutSec * 1000);
    o.signal.addEventListener('abort', stop, { once: true });
    const collect = (chunk: Buffer, error: boolean) => {
      const value = chunk.subarray(0, remaining); remaining -= value.length;
      if (error) stderr += value.toString(); else stdout += value.toString();
    };
    child.stdout.on('data', (chunk: Buffer) => collect(chunk, false));
    child.stderr.on('data', (chunk: Buffer) => collect(chunk, true));
    const clear = () => { clearTimeout(timer); o.signal.removeEventListener('abort', stop); };
    child.once('error', (error) => { clear(); reject(error); });
    child.once('close', async (code) => {
      clear();
      try { await stopping; resolve({ exitCode: code ?? -1, stdout, stderr, timedOut }); } catch (error) { reject(error); }
    });
  });
}
export class DockerSandboxDriver implements SandboxDriver {
  async cleanup(runId: string) {
    const cli = process.env.SKILL_SANDBOX_CLI || 'docker';
    await cliCommand(cli, ['rm', '-f', `mss-skill-${runId}`]);
  }
  private async container<T>(o: SandboxOptions, use: (exec: ContainerExec) => Promise<T>): Promise<T> {
    const cli = process.env.SKILL_SANDBOX_CLI || 'docker';
    const name = `mss-skill-${o.runId}`;
    const exec: ContainerExec = (args, maxBytes) => execute(cli, ['exec', name, ...args], o, name, maxBytes);
    const start = await execute(cli, dockerArgs({ ...o, command: ['sleep', 'infinity'] }, name), o, name);
    if (start.exitCode !== 0) throw new Error('sandbox_start_failed');
    try {
      return await use(exec);
    } finally {
      await this.cleanup(o.runId);
    }
  }

  withSession<T>(o: SandboxOptions, use: (session: SandboxSession) => Promise<T>): Promise<T> {
    return this.container(o, async (exec) => {
      const answer = await use({ execute: async (args) => {
        const result = await exec(args);
        o.signal.throwIfAborted();
        if (result.timedOut) throw new Error('agent_timeout');
        return result;
      } });
      await exportSessionFiles(exec, o.workdirMounts.output, 'python3');
      return answer;
    });
  }

  run(o: SandboxOptions) {
    return this.container(o, async (exec) => {
      const result = await exec(o.command);
      if (result.exitCode === 0 && !result.timedOut) {
        await exportSessionFiles(exec, o.workdirMounts.output, o.command[0], o.outputPatterns);
      }
      return result;
    });
  }
}
export class LocalSandboxDriver implements SandboxDriver {
  async run(o: SandboxOptions) {
    if (process.env.NODE_ENV === 'production' || process.env.SKILL_SANDBOX_DRIVER !== 'local') throw new Error('local_driver_forbidden');
    return execute(o.command[0], o.command.slice(1), o);
  }
}
export type SkillDriver = SandboxDriver | { readonly native: true; cleanup?: never };

export function configuredSkillDriver() {
  return process.env.SKILL_SANDBOX_DRIVER || (process.platform === 'win32' ? 'native' : 'docker');
}

export function createSandboxDriver(): SkillDriver {
  const driver = configuredSkillDriver();
  if (driver === 'native') return { native: true };
  if (driver === 'local' && process.env.NODE_ENV !== 'production') return new LocalSandboxDriver();
  if (driver === 'docker') return new DockerSandboxDriver();
  throw new Error('invalid_or_unsafe_sandbox_driver');
}

// /output 是限额 tmpfs。逐个从容器复制普通文件，用户代码无法写入宿主目录。
const listOutput = "import json, os; print(json.dumps(os.listdir('/output')))";
const readOutput = [
  'import base64, os, stat, sys',
  'fd = os.open(os.path.join("/output", sys.argv[1]), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)',
  'with os.fdopen(fd, "rb") as f:',
  ' s = os.fstat(f.fileno())',
  ' if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or not 0 < s.st_size <= 20*1024**2: sys.exit(2)',
  ' data = f.read(20*1024**2+1)',
  ' if len(data) != s.st_size: sys.exit(2)',
  ' sys.stdout.buffer.write(base64.b64encode(data))',
].join('\n');
type ContainerExec = (args: string[], maxBytes?: number) => Promise<SandboxResult>;
const nodeListOutput = "process.stdout.write(JSON.stringify(require('fs').readdirSync('/output')))";
const nodeReadOutput = [
  "const fs = require('fs'), p = require('path'), c = fs.constants;",
  "const fd = fs.openSync(p.join('/output', process.argv[1]), c.O_RDONLY | c.O_NOFOLLOW | c.O_NONBLOCK);",
  "const s = fs.fstatSync(fd);",
  "if (!s.isFile() || s.nlink !== 1 || s.size < 1 || s.size > 20 * 1024 ** 2) process.exit(2);",
  "const buf = Buffer.alloc(s.size + 1);",
  "if (fs.readSync(fd, buf) !== s.size) process.exit(2);",
  "process.stdout.write(buf.subarray(0, s.size).toString('base64'));",
].join('\n');
async function exportSessionFiles(exec: ContainerExec, output: string, runtime: string, patterns?: RegExp[]) {
  const node = runtime === 'node';
  const list = node ? ['node', '-e', nodeListOutput] : ['python3', '-I', '-S', '-c', listOutput];
  const read = node ? ['node', '-e', nodeReadOutput, '--'] : ['python3', '-I', '-S', '-c', readOutput];
  const listed = await exec(list);
  if (listed.exitCode !== 0) throw new Error('agent_artifact_list_failed');
  const names: unknown = JSON.parse(listed.stdout);
  if (!Array.isArray(names) || names.length > 100) throw new Error('too_many_artifacts');
  let total = 0;
  for (const name of names) {
    if (patterns && !patterns.some((pattern) => pattern.test(name))) continue;
    if (typeof name !== 'string' || name.length > 240 || /[\/\\:\x00-\x1f\x7f]/.test(name) || !/\.(md|txt|json|xlsx|png)$/.test(name)) {
      throw new Error('unsupported_agent_artifact');
    }
    const file = await exec([...read, name], 4 * Math.ceil(20 * 1024 ** 2 / 3));
    if (file.exitCode !== 0) throw new Error('invalid_artifact');
    const bytes = Buffer.from(file.stdout, 'base64');
    total += bytes.length;
    if (total > 100 * 1024 ** 2) throw new Error('artifacts_too_large');
    await writeFile(join(output, name), bytes, { flag: 'wx', mode: 0o600 });
  }
}
