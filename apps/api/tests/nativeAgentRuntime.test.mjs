/**
 * [INPUT]: 使用本地模拟模型、评论 CSV 和临时输出目录。
 * [OUTPUT]: 验证无容器 Agent 的工具范围、真实产物与文件名限制。
 * [POS]: 原生 Worker 回归测试通过真实模型客户端发起工具调用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const { runAgentSkill } = require('../dist/skill-worker/agent-harness');
const { createNativeAgentTools } = require('../dist/skill-worker/native-agent-tools');

function call(name, args, index) {
  return { content: null, tool_calls: [{ id: 'tool-' + index, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
}

test('原生 Agent 固定 Skill、在本次附件上执行工具并交付 Excel，无需容器', async (t) => {
  const outputDir = await mkdtemp(join(tmpdir(), 'mss-native-agent-'));
  t.after(() => rm(outputDir, { force: true, recursive: true }));
  const inputs = new Map([['0-review.csv', Buffer.from('site,rating\nUK,1\nUK,3\nUS,5\n')]]);
  const replies = [
    call('list_inputs', {}, 1),
    call('summarize_reviews', { name: '0-review.csv' }, 2),
    call('write_text_artifact', { name: '结论.md', content: '英国差评率为 50%。' }, 3),
    { content: '已生成英国和美国的评论报告。' },
    call('execute', { command: 'unregistered-command' }, 4),
  ];
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const reply = replies[requests.length];
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'chat-' + requests.length, object: 'chat.completion', created: 1, model: 'fixture',
      choices: [{ index: 0, message: { role: 'assistant', ...reply }, finish_reason: reply?.tool_calls ? 'tool_calls' : 'stop' }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const events = [];
  const invoke = () => runAgentSkill({
    runId: 'fixture', name: 'review-analysis', task: '生成报告', signal: AbortSignal.timeout(15000),
    native: { instructions: '按站点统计本次 CSV 的评分。', inputs, outputDir },
    model: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'fixture', model: 'fixture' },
    onToolEvent: async (type, event) => events.push([type, event.name]),
  });
  assert.equal(await invoke(), '已生成英国和美国的评论报告。');
  assert.deepEqual(requests[0].tools.map((item) => item.function.name).sort(), ['list_inputs', 'read_input', 'summarize_reviews', 'write_text_artifact']);
  assert.match(JSON.stringify(requests[0].messages[0].content), /按站点统计本次 CSV 的评分/);
  assert.match(JSON.stringify(requests[1].messages.at(-1).content), /0-review\.csv/);
  assert.match(JSON.stringify(requests[2].messages.at(-1).content), /review-summary\.xlsx/);
  const workbook = XLSX.read(await readFile(join(outputDir, 'review-summary.xlsx')), { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
  assert.deepEqual(rows[1], ['UK', 2, 2, 1, 0.5]);
  assert.equal(await readFile(join(outputDir, '结论.md'), 'utf8'), '英国差评率为 50%。');
  assert.deepEqual(events, ['list_inputs', 'summarize_reviews', 'write_text_artifact'].flatMap((name) => [['step_start', name], ['step_end', name]]));
  await assert.rejects(invoke(), /agent_tool_not_available/);
  assert.equal(requests.length, 5);
});

test('原生工具只读本次文本附件，禁止路径和覆盖，遵守取消信号', async (t) => {
  const outputDir = await mkdtemp(join(tmpdir(), 'mss-native-tools-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const abort = new AbortController();
  const inputs = new Map([
    ['资料.txt', Buffer.from('仅供本次任务')], ['过长.txt', Buffer.alloc(48001)],
    ['报告.xlsx', Buffer.alloc(1)], ['有误.txt', Buffer.from([0xff])],
  ]);
  const tools = createNativeAgentTools({ instructions: '', inputs, outputDir }, abort.signal);
  const read = tools.find((item) => item.name === 'read_input');
  const write = tools.find((item) => item.name === 'write_text_artifact');
  assert.equal(await read.invoke({ name: '资料.txt' }), '仅供本次任务');
  for (const name of ['../资料.txt', 'C:\\Windows\\win.ini', '过长.txt', '报告.xlsx', '有误.txt']) {
    await assert.rejects(read.invoke({ name }));
  }
  for (const name of ['..\\leak.txt', '../leak.txt', 'CON.txt', 'aux .md', 'LPT¹.txt', 'C:report.md', 'file.txt:ads.md', 'notes.cmd']) {
    await assert.rejects(write.invoke({ name, content: 'sample' }));
  }
  await assert.rejects(write.invoke({ name: 'result.json', content: '{' }));
  assert.deepEqual(await readdir(outputDir), []);
  const writes = await Promise.allSettled(['report.txt', 'REPORT.txt'].map((name) => write.invoke({ name, content: 'text' })));
  assert.deepEqual(writes.map((item) => item.status).sort(), ['fulfilled', 'rejected']);
  abort.abort();
  await assert.rejects(read.invoke({ name: '资料.txt' }));
  await assert.rejects(write.invoke({ name: 'new.md', content: 'sample' }));
  assert.equal((await readdir(outputDir)).length, 1);
});
