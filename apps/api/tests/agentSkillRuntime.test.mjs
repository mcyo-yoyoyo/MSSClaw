/**
 * [INPUT]: 使用 ZIP 样本、离线镜像和模拟工具调用网关。
 * [OUTPUT]: 验证归档契约以及多轮间文件、权限和事件。
 * [POS]: Worker 的运行回归，独立于成员业务数据库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { zipSync } = require('fflate');
const { validateAgentPackage } = require('../dist/skill-worker/package');
const { runAgentSkill } = require('../dist/skill-worker/agent-harness');
const { DockerSandboxDriver } = require('../dist/skill-worker/sandbox-driver');
const skill = '---\nname: report\ndescription: Summarize a file\n---\nInclude the invoice count.';
const archive = (files) => Buffer.from(zipSync(Object.fromEntries(
  Object.entries(files).map(([path, value]) => [path, Buffer.from(value)]),
)));

test('agent package accepts one versioned Skill and rejects traversal, ambiguous roots and invalid metadata', () => {
  const pkg = validateAgentPackage(archive({ 'report/SKILL.md': skill, 'report/scripts/sum.py': 'print(2)', '__MACOSX/report/._SKILL.md': 'metadata' }));
  assert.equal(pkg.name, 'report');
  assert.ok(pkg.files.has('scripts/sum.py'));
  assert.equal(validateAgentPackage(archive({ 'SKILL.md': skill })).name, 'report');
  for (const files of [
    { '../SKILL.md': skill }, { 'report/SKILL.md': skill, 'other.txt': 'outside' },
    { 'SKILL.md': skill, 'other/SKILL.md': skill }, { 'SKILL.md': 'Hello' },
    { 'SKILL.md': skill.replace('report', '../../unsafe') },
  ]) assert.throws(() => validateAgentPackage(archive(files)));
});

test('real container pins SKILL.md, runs two tools in one session, exports a private workspace file and cleans up', async (t) => {
  const image = process.env.SKILL_TEST_IMAGE || 'mssclaw-python:1';
  const cli = process.env.SKILL_SANDBOX_CLI || 'docker';
  if (spawnSync(cli, ['image', 'inspect', image], { stdio: 'ignore', timeout: 5000 }).status !== 0) {
    t.skip('离线沙箱镜像未导入'); return;
  }
  const root = await mkdtemp(join(tmpdir(), 'mss-harness-test-'));
  const runId = randomUUID();
  const workdirMounts = Object.fromEntries(['skill', 'input', 'output'].map((name) => [name, join(root, name)]));
  const requests = [];
  const replies = [
    { tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'execute', arguments: JSON.stringify({ command: 'cat /input/count.txt > /tmp/intermediate' }) } }], content: null },
    { tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'execute', arguments: JSON.stringify({ command: 'cat /tmp/intermediate | tee /output/result.txt' }) } }], content: null },
    { content: '共有 17 条记录。' },
  ];
  const gateway = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const response = replies[requests.length];
    requests.push(JSON.parse(body));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'chat-' + requests.length, object: 'chat.completion', created: 1, model: 'fixture-model',
      choices: [{ index: 0, message: { role: 'assistant', ...response }, finish_reason: response?.tool_calls ? 'tool_calls' : 'stop' }] }));
  });
  try {
    for (const dir of Object.values(workdirMounts)) await mkdir(dir);
    await mkdir(join(workdirMounts.skill, 'report'));
    await writeFile(join(workdirMounts.skill, 'report', 'SKILL.md'), skill);
    await writeFile(join(workdirMounts.input, 'count.txt'), '17');
    await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
    const signal = AbortSignal.timeout(90000);
    const driver = new DockerSandboxDriver();
    const events = [];
    const options = {
      image, runId, workdirMounts, command: [], env: {}, memoryMb: 128, cpus: 1, timeoutSec: 30, networkPolicy: 'none', signal,
    };
    const invoke = () => driver.withSession(options, (session) => runAgentSkill({
      runId, name: 'report', task: '汇总输入文件', session, signal,
      model: { baseUrl: `http://127.0.0.1:${gateway.address().port}/v1`, apiKey: 'fake-test-token', model: 'fixture-model' },
      onToolEvent: async (type, event) => events.push([type, event.name]),
    }));
    assert.equal(await invoke(), '共有 17 条记录。');
    assert.equal(requests.length, 3);
    assert.match(JSON.stringify(requests[0].messages), /Include the invoice count/);
    assert.deepEqual(requests[0].tools.map((tool) => tool.function.name).sort(), ['execute', 'glob', 'grep', 'ls', 'read_file', 'write_file']);
    assert.match(JSON.stringify(requests[2].messages.filter((m) => m.role === 'tool')), /17/);
    assert.equal(await readFile(join(workdirMounts.output, 'result.txt'), 'utf8'), '17');
    assert.deepEqual(events.map(([type]) => type), ['step_start', 'step_end', 'step_start', 'step_end']);
    await t.test('连续调用达到八轮后终止，并销毁容器', async () => {
      for (let i = 0; i < 9; i++) {
        replies.push({ tool_calls: [{ id: 'loop-' + i, type: 'function', function: {
          name: 'execute', arguments: JSON.stringify({ command: 'pwd' }),
        } }], content: null });
      }
      await assert.rejects(invoke(), /agent_step_limit/);
      assert.equal(requests.length, 11);
    });
    await t.test('产物拒绝符号链接', async () => {
      await assert.rejects(driver.withSession(options, (session) =>
        session.execute(['ln', '-s', '/input/count.txt', '/output/leak.txt'])), /invalid_artifact/);
    });
    assert.notEqual(spawnSync(cli, ['inspect', `mss-skill-${runId}`], { stdio: 'ignore' }).status, 0);
  } finally {
    gateway.closeAllConnections();
    gateway.close();
    await rm(root, { recursive: true, force: true });
  }
});
