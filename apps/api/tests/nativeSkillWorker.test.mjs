/**
 * [INPUT]: 使用隔离 PostgreSQL、部署示例包、内存文件存储与本地模型响应。
 * [OUTPUT]: 验证生产原生 Worker 的入队、执行、失败和成员产物下载。
 * [POS]: 通过网页使用的控制器覆盖原生固定脚本及 Agent 运行链路。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { zipSync } from 'fflate';
import XLSX from 'xlsx';
import { SkillRunLauncher } from '../dist/executions/skill-run-launcher.js';
import { SkillRunsController } from '../dist/executions/skill-runs.controller.js';
import { PersistenceService } from '../dist/persistence/persistence.service.js';
import { createSandboxDriver } from '../dist/skill-worker/sandbox-driver.js';
import { SkillRunService } from '../dist/skill-worker/skill-run.service.js';
import { SkillWorker } from '../dist/skill-worker/skill-worker.js';
import { createTestDatabase } from './helpers/pgTestDatabase.mjs';

const examples = fileURLToPath(new URL('../../../deploy/sandbox/examples/', import.meta.url));
const alice = 'Bearer alice';
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function memoryBlobs() {
  const records = new Map();
  return {
    async putBase64({ name, mimeType, dataBase64, privateOwner }) {
      const bytes = Buffer.from(dataBase64, 'base64');
      const id = randomUUID().replaceAll('-', '');
      const meta = { id, name, mimeType, privateOwner, size: bytes.length, deleteToken: randomUUID() };
      records.set(id, { meta, bytes });
      return meta;
    },
    async get(id) {
      const { meta, bytes } = records.get(id);
      return { meta, stream: Readable.from([bytes]) };
    },
    async delete(id, token) {
      assert.equal(records.get(id).meta.deleteToken, token);
      records.delete(id);
    },
  };
}

async function download(controller, runId, artifact) {
  const chunks = [];
  const headers = new Map();
  const response = new Writable({ write(chunk, encoding, done) { chunks.push(chunk); done(); } });
  response.setHeader = (name, value) => headers.set(name, value);
  const end = finished(response);
  await controller.download(runId, artifact.id, response, alice);
  await end;
  assert.equal(headers.get('Cache-Control'), 'private, no-store');
  assert.equal(headers.get('Content-Type'), artifact.mimeType);
  return Buffer.concat(chunks);
}

function workbookRows(bytes) {
  const book = XLSX.read(bytes, { type: 'buffer' });
  return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 });
}

test('原生生产 Worker 从网页运行接口领取 Skill 并返回私有产物', async (t) => {
  const db = await createTestDatabase('native_skill_worker');
  const prisma = new PrismaClient({ datasourceUrl: db.url });
  const previous = { ...process.env };
  t.after(async () => {
    process.env = previous;
    await prisma.$disconnect();
    await db.drop();
  });
  Object.assign(process.env, {
    NODE_ENV: 'production', SKILL_SANDBOX_DRIVER: 'native',
    SKILL_SANDBOX_CLI: 'missing-container-cli-for-native-test',
    SKILL_AGENT_EXECUTION_ENABLED: 'true', SKILL_SCRIPT_EXECUTION_ENABLED: 'true',
  });
  const blobs = memoryBlobs();
  const catalog = new PersistenceService(prisma, blobs);
  const runs = new SkillRunService(prisma);
  const sessions = { me: async (id) => ({ ok: true, user: { id, platformRole: 'business_user', regionId: null, deptIds: [] } }) };
  const controller = new SkillRunsController(runs, sessions, blobs, new SkillRunLauncher(runs, blobs, catalog));
  const worker = new SkillWorker(runs, blobs, createSandboxDriver(), 'native-worker');
  async function publish(id, mode, files) {
    const pkg = await blobs.putBase64({ name: id + '.zip', mimeType: 'application/zip', dataBase64: Buffer.from(zipSync(files)).toString('base64') });
    await catalog.createCatalogItem('skills', {
      id, version: '1', name: id, category: 'office', author: 'Alice', published: true, callable: true,
      desc: '原生 Worker 集成测试', command: '/' + id, connector: '', icon: 'fa-cube', tags: [],
      visibility: 'private', publisherUserId: 'alice', executionMode: mode, packageBlob: { id: pkg.id },
    });
    return pkg.id;
  }
  async function execute(id) {
    const claimed = await runs.claim('native-worker');
    assert.equal(claimed?.id, id);
    await worker.execute(claimed);
    return controller.get(id, alice);
  }
  const files = {
    'skill.json': await readFile(join(examples, 'excel-summary', 'skill.json')),
    'scripts/main.py': await readFile(join(examples, 'excel-summary', 'scripts', 'main.py')),
  };

  await t.test('固定脚本的 Excel、Markdown 和步骤可从原有接口取得', async () => {
    await publish('excel', 'script', files);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['amount'], [10], [20]]), '金额');
    const dataBase64 = XLSX.write(workbook, { type: 'base64', bookType: 'xlsx' });
    const input = await controller.upload({ name: '数据.xlsx', mimeType: mime, dataBase64 }, alice);
    assert.equal((await blobs.get(input.id)).meta.privateOwner, 'alice');
    const queued = await controller.create({ skillId: 'excel', inputBlobIds: [input.id] }, alice);
    assert.equal(queued.status, 'queued');
    const result = await execute(queued.id);
    assert.equal(result.status, 'succeeded', result.error);
    assert.deepEqual(result.artifacts.map(a => a.name).sort(), ['summary.md', 'summary.xlsx']);
    const report = result.artifacts.find(a => a.name === 'summary.xlsx');
    const markdown = result.artifacts.find(a => a.name === 'summary.md');
    const [header, amount] = workbookRows(await download(controller, result.id, report));
    assert.equal(amount[0], 'amount');
    assert.equal(amount[header.indexOf('count')], 2);
    assert.equal(amount[header.indexOf('mean')], 15);
    assert.match((await download(controller, result.id, markdown)).toString(), /2 行、1 列/);
    for (const artifact of result.artifacts) assert.equal((await blobs.get(artifact.id)).meta.privateOwner, 'alice');
    await assert.rejects(controller.download(result.id, report.id, {}, 'Bearer bob'), /skill_run_not_found/);
    const events = await controller.events(result.id, '0', alice);
    assert.deepEqual(events.filter(e => e.type === 'step_end').map(e => e.payload.name), ['prepare', 'execute', 'artifacts']);
    assert.deepEqual(events.filter(e => e.type === 'artifact').map(e => e.payload.id).sort(), result.artifacts.map(a => a.id).sort());
    assert.equal(events.at(-1).payload.status, 'succeeded');
  });

  await t.test('未声明预装工具的旧包在入队和存量任务执行时都被拒绝', async () => {
    const manifest = JSON.parse(files['skill.json']);
    delete manifest.nativeTool;
    const pkgId = await publish('legacy', 'script', { ...files, 'skill.json': Buffer.from(JSON.stringify(manifest)) });
    await assert.rejects(controller.create({ skillId: 'legacy' }, alice), /未适配原生执行/);
    assert.equal(await prisma.skillRun.count({ where: { skillId: 'legacy' } }), 0);
    const old = await runs.enqueue('alice', 'legacy', '1', { id: pkgId }, []);
    const result = await execute(old.id);
    assert.equal(result.status, 'failed');
    assert.match(result.error, /未适配原生执行/);
    assert.deepEqual(result.artifacts, []);
  });

  await t.test('Agent 的模型调用、评论统计和私有工作簿走同一 Worker', async (subtest) => {
    const doc = await readFile(join(examples, 'review-analysis', 'SKILL.md'));
    await publish('reviews', 'agent', { 'SKILL.md': doc });
    const requests = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      const call = { id: 'reviews-1', type: 'function', function: { name: 'summarize_reviews', arguments: JSON.stringify({ name: '0-input.csv' }) } };
      const message = requests.length === 1 ? { role: 'assistant', content: null, tool_calls: [call] } : { role: 'assistant', content: '已生成评论汇总。' };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'chat-' + requests.length, object: 'chat.completion', created: 1, model: 'fixture',
        choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    subtest.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    Object.assign(process.env, { LLM_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1', LLM_MODEL: 'fixture', LLM_API_KEY: 'fixture' });
    const input = await controller.upload({ name: 'input.csv', mimeType: 'text/csv', dataBase64: Buffer.from('site,rating\nUK,1\nUK,3\n').toString('base64') }, alice);
    const queued = await controller.create({ skillId: 'reviews', task: '生成评论汇总', inputBlobIds: [input.id] }, alice);
    const result = await execute(queued.id);
    assert.equal(result.status, 'succeeded', result.error);
    assert.equal(result.answer, '已生成评论汇总。');
    assert.equal(requests.length, 2);
    assert.deepEqual(result.artifacts.map(a => a.name), ['review-summary.xlsx']);
    const [report] = result.artifacts;
    assert.equal((await blobs.get(report.id)).meta.privateOwner, 'alice');
    assert.deepEqual(workbookRows(await download(controller, result.id, report))[1], ['UK', 2, 2, 1, 0.5]);
    const events = await controller.events(result.id, undefined, alice);
    assert.ok(events.some(e => e.type === 'step_end' && e.payload.name === 'summarize_reviews'));
    assert.equal(events.at(-1).payload.answer, result.answer);
  });
});
