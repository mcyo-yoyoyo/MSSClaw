// 第 3 期资产表：快照拆行写入、读回原样、校验与删除约束。全部跑在临时 PG schema 上。
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { PersistenceService } from '../dist/persistence/persistence.service.js';
import { CenterRecordService } from '../dist/centers/center-record.service.js';
import { PortalAnalyticsService } from '../dist/persistence/portal-analytics.service.js';
import { prepareAssets, readAssets, replaceAssets } from '../dist/persistence/asset-catalog.js';
import { ensureWorkspace } from '../dist/workspaces/workspace-setting.js';
import { createTestDatabase } from './helpers/pgTestDatabase.mjs';

const WS = 'ws-cn-marketing';
let database;
let prisma;

before(async () => {
  database = await createTestDatabase('asset_tables');
  prisma = new PrismaClient({ datasourceUrl: database.url });
});

after(async () => {
  await prisma?.$disconnect();
  await database?.drop();
});

beforeEach(async () => {
  for (const table of ['agent_skill', 'skill_version', 'agent', 'skill', 'tool', 'automation', 'kb_document', 'asset_approval', 'app_setting']) {
    await prisma.$executeRawUnsafe(`DELETE FROM "${table}"`);
  }
  await ensureWorkspace(prisma);
});

const approval = (assetId, status) =>
  prisma.assetApproval.create({
    data: {
      id: `apr-${assetId}`, position: 0, kind: 'skill', assetId, assetName: assetId, submitterName: 't',
      stepIndex: 0, status, createdAt: new Date(), updatedAt: new Date(),
    },
  });
const skill = (id, extra = {}) => ({
  id, name: id, desc: '', category: 'office', command: `/${id}`, author: 't',
  version: '1.0', connector: '', published: false, invokes: 0, icon: 'fa-puzzle-piece', tags: [], ...extra,
});
const agent = (id, skillIds = [], extra = {}) => ({
  id, name: id, desc: '', category: 'office', bizLine: '', homeTag: 'mkt', author: 't',
  published: true, invokes: 0, skillIds, chatId: `chat-${id}`, icon: 'fa-robot', color: 'rose', ...extra,
});
const tool = (id, extra = {}) => ({
  id, name: id, desc: '', category: 'external', author: 't', published: true, invokes: 0, icon: 'fa-cube', tags: [], ...extra,
});

test('快照写入后原样读回：顺序、详情、版本、编排都保留，空值不输出', async () => {
  const skills = [
    skill('skill-b', {
      cases: [{ title: '案例' }],
      envInfo: { framework: 'node' },
      versions: [
        { version: '2.0', status: 'active', packageBlob: { id: 'b2', url: '/api/v1/blobs/b2', name: 'b2.zip', size: 2, uploadedAt: 'x' } },
        { version: '1.0', status: 'retired' },
      ],
      createdAt: '2026-09-01',
      contentUpdatedAt: '2026-10-25T12:00:00Z',
      ownerRegionId: null,
    }),
    skill('skill-a'),
  ];
  const agents = [agent('agent-1', ['skill-a', 'skill-b', 'skill-a'], { capabilities: ['写作'], systemPrompt: '人设' })];
  await prisma.$transaction(async (tx) => {
    await replaceAssets(tx, 'skill', skills);
    await replaceAssets(tx, 'agent', agents);
  });

  const storedSkills = await readAssets(prisma, 'skill');
  assert.deepEqual(storedSkills.map((item) => item.id), ['skill-b', 'skill-a']);
  const { ownerRegionId: _dropped, ...expectedB } = skills[0];
  assert.deepEqual(storedSkills[0], expectedB);
  assert.equal('ownerRegionId' in storedSkills[0], false);

  const [storedAgent] = await readAssets(prisma, 'agent');
  assert.deepEqual(storedAgent.skillIds, ['skill-a', 'skill-b'], '编排去重，保留首次出现的顺序');
  assert.deepEqual(storedAgent.capabilities, ['写作']);
  assert.equal(storedAgent.systemPrompt, '人设');
});

test('只重写有变化的行；从快照里去掉的行连同子表一起删除', async () => {
  await replaceAssets(prisma, 'skill', [skill('keep'), skill('drop', { versions: [{ version: '1.0' }] })]);
  const before = await prisma.skill.findUnique({ where: { id: 'keep' } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await replaceAssets(prisma, 'skill', [skill('keep')]);
  const after = await prisma.skill.findUnique({ where: { id: 'keep' } });
  assert.equal(after.updatedAt.getTime(), before.updatedAt.getTime(), '内容和位置都没变的行不重写');
  assert.equal(await prisma.skill.count({ where: { id: 'drop' } }), 0);
  assert.equal(await prisma.skillVersion.count(), 0, 'Skill 删除时版本级联删除');
});

test('校验：未知字段、必填缺失、类型不符、重复 id、重复版本号都在写库前拒绝', () => {
  assert.throws(() => prepareAssets('tool', [tool('t1', { surprise: 1 })]), /invalid_tool:t1:unknown_field_surprise/);
  const { author: _author, ...noAuthor } = tool('t2');
  assert.throws(() => prepareAssets('tool', [noAuthor]), /invalid_tool:t2:author_required/);
  assert.throws(() => prepareAssets('tool', [tool('t3', { externalSortOrder: '3' })]), /externalSortOrder_must_be_int/);
  assert.throws(() => prepareAssets('tool', [tool('t4'), tool('t4')]), /duplicate_id/);
  assert.throws(
    () => prepareAssets('skill', [skill('s1', { versions: [{ version: '1.0' }, { version: '1.0' }] })]),
    /duplicate_version_1\.0/,
  );
  assert.throws(
    () => prepareAssets('skill', [skill('s2', { contentUpdatedAt: 123 })]),
    /contentUpdatedAt_must_be_string/,
  );
});

test('货架删掉 Agent 后，中心接口和看板目录都不再有它；省略的列表保持不变', async () => {
  const service = new PersistenceService(prisma);
  await service.putMarketplace(WS, { agents: [agent('agent-keep'), agent('agent-drop')], skills: [], automations: [], kbDocs: [] });
  await service.putMarketplace(WS, { agents: [agent('agent-keep')] });

  const centers = new CenterRecordService(prisma);
  assert.deepEqual((await centers.list(WS, 'agent')).map((item) => item.id), ['agent-keep']);
  const catalog = await new PortalAnalyticsService(prisma).readAssetCatalog(WS);
  assert.equal(catalog.some((row) => row.contentId === 'agent-drop'), false);

  await service.putMarketplace(WS, { skills: [skill('skill-new')] });
  assert.deepEqual((await readAssets(prisma, 'agent')).map((item) => item.id), ['agent-keep'], '没带 agents 列表时不动 Agent');
});

test('删除下架 Skill：同时从 Agent 编排摘掉，审批记录不动', async () => {
  const service = new PersistenceService(prisma);
  await service.putMarketplace(WS, {
    skills: [skill('skill-delete'), skill('skill-other')],
    agents: [agent('agent-keep', ['skill-delete', 'skill-other'])],
  });
  await approval('skill-delete', 'approved');

  await service.putMarketplace(WS, { skills: [skill('skill-other')] });

  assert.deepEqual((await readAssets(prisma, 'skill')).map((item) => item.id), ['skill-other']);
  assert.deepEqual((await readAssets(prisma, 'agent'))[0].skillIds, ['skill-other']);
  assert.equal(await prisma.assetApproval.count(), 1);
  assert.deepEqual(await new CenterRecordService(prisma).list(WS, 'skill').then((items) => items.map((item) => item.id)), ['skill-other']);
});

for (const state of [{ published: true }, { pending: true }]) {
  test(`拒绝删除 ${JSON.stringify(state)} 的 Skill，原记录不变`, async () => {
    const service = new PersistenceService(prisma);
    await service.putMarketplace(WS, { skills: [skill('skill-delete', { published: Boolean(state.published) })] });
    if (state.pending) {
      await approval('skill-delete', 'pending');
    }
    await assert.rejects(service.putMarketplace(WS, { skills: [] }), /仅可删除已下架/);
    assert.deepEqual((await readAssets(prisma, 'skill')).map((item) => item.id), ['skill-delete']);
  });
}

test('旧版 Agent Studio：改人设写回系统提示词，推进状态提示去货架运营', async () => {
  await replaceAssets(prisma, 'agent', [agent('agent-1')]);
  const centers = new CenterRecordService(prisma);
  const updated = await centers.updatePayload(WS, 'agent', 'agent-1', { persona: '新的人设' });
  assert.equal(updated.persona, '新的人设');
  assert.equal((await readAssets(prisma, 'agent'))[0].systemPrompt, '新的人设');
  await assert.rejects(centers.updatePayload(WS, 'agent', 'agent-1', { status: 'online' }), /货架运营/);
  await assert.rejects(centers.advanceAgentStatus(WS, 'agent-1'), /货架运营/);
});

test('全新库读取工具目录返回空列表，不写入种子或目录元数据', async () => {
  const service = new PersistenceService(prisma);
  const catalog = await service.getGlobalTools();
  assert.deepEqual(catalog.tools, []);
  assert.equal(catalog.initialized, false);
  assert.equal(await prisma.tool.count(), 0);
  assert.equal(await prisma.appSetting.findUnique({ where: { settingKey: 'tool-catalog.meta' } }), null);
  await replaceAssets(prisma, 'tool', [tool('imported-tool')]);
  assert.equal((await service.getGlobalTools()).tools[0].id, 'imported-tool');
});

test('目录里的 Skill 和工具按单条增删改查，新建排到最前', async () => {
  const service = new PersistenceService(prisma);
  await service.createCatalogItem('skills', skill('skill-a'));
  await service.createCatalogItem('skills', skill('skill-b', { versions: [{ version: '1.0', notes: '初版' }] }));
  assert.deepEqual((await service.listCatalog('skills')).skills.map((item) => item.id), ['skill-b', 'skill-a']);

  const detail = await service.getCatalogItem('skills', 'skill-b');
  assert.equal(detail.versions[0].notes, '初版');
  const renamed = await service.updateCatalogItem('skills', 'skill-a', skill('skill-a', { name: '改名' }));
  assert.equal(renamed.name, '改名');
  assert.deepEqual((await service.listCatalog('skills')).skills.map((item) => item.id), ['skill-b', 'skill-a']);

  const replaced = await service.updateCatalogItem('skills', 'skill-b', skill('skill-b', { versions: [{ version: '2.0', notes: '新版' }] }));
  assert.deepEqual(replaced.versions.map((item) => item.version), ['2.0']);

  await assert.rejects(() => service.createCatalogItem('skills', skill('skill-a')), /catalog_id_exists/);
  await assert.rejects(() => service.updateCatalogItem('skills', 'missing', skill('missing')), /catalog_not_found/);
  await assert.rejects(() => service.updateCatalogItem('skills', 'skill-a', skill('other')), /catalog_id_mismatch/);
  await assert.rejects(() => service.listCatalog('widgets'), /catalog_resource_not_found/);

  const { id: _omit, ...noId } = skill('ignored');
  const minted = await service.createCatalogItem('skills', noId);
  assert.equal(typeof minted.id, 'string');
  assert.equal(minted.id.length > 0, true);
  assert.equal((await service.listCatalog('skills')).skills[0].id, minted.id);

  await service.createCatalogItem('tools', tool('tool-a'));
  await service.createCatalogItem('tools', tool('tool-b'));
  assert.deepEqual((await service.listCatalog('tools')).tools.map((item) => item.id), ['tool-b', 'tool-a']);
  const toolUpdated = await service.updateCatalogItem('tools', 'tool-a', tool('tool-a', { name: '工具 A' }));
  assert.equal(toolUpdated.name, '工具 A');
  assert.deepEqual((await service.listCatalog('tools')).tools.map((item) => item.id), ['tool-b', 'tool-a']);
  assert.deepEqual(await service.deleteCatalogItem('tools', 'tool-b'), { ok: true });
  assert.deepEqual((await service.listCatalog('tools')).tools.map((item) => item.id), ['tool-a']);
  const globalTools = await service.getGlobalTools();
  assert.equal(globalTools.initialized, false);
  assert.equal(globalTools.tools[0].id, 'tool-a');
  await assert.rejects(() => service.deleteCatalogItem('tools', 'tool-b'), /catalog_not_found/);
});

test('目录删除下架 Skill 时摘掉 Agent 编排；已上架或待审批不能删', async () => {
  const service = new PersistenceService(prisma);
  await service.createCatalogItem('skills', skill('skill-delete'));
  await service.createCatalogItem('skills', skill('skill-other'));
  await service.createCatalogItem('agents', agent('agent-keep', ['skill-delete', 'skill-other']));
  await approval('skill-delete', 'approved');

  assert.deepEqual(await service.deleteCatalogItem('skills', 'skill-delete'), { ok: true });
  assert.deepEqual((await service.listCatalog('skills')).skills.map((item) => item.id), ['skill-other']);
  assert.deepEqual((await service.getCatalogItem('agents', 'agent-keep')).skillIds, ['skill-other']);
  assert.equal(await prisma.assetApproval.count(), 1);
  assert.equal(await prisma.skillVersion.count(), 0);

  await service.createCatalogItem('skills', skill('skill-live', { published: true, versions: [{ version: '1.0' }] }));
  await assert.rejects(() => service.deleteCatalogItem('skills', 'skill-live'), /仅可删除已下架/);
  assert.equal(await prisma.skillVersion.count(), 1);

  await service.createCatalogItem('skills', skill('skill-pending'));
  await approval('skill-pending', 'pending');
  await assert.rejects(() => service.deleteCatalogItem('skills', 'skill-pending'), /仅可删除已下架/);
  assert.equal((await service.getCatalogItem('skills', 'skill-pending')).id, 'skill-pending');
});

test('目录 Agent 详情带回 Skill 名称，知识文档和自动化也能单条写入', async () => {
  const service = new PersistenceService(prisma);
  await service.createCatalogItem('skills', skill('skill-a', { name: '评分采集' }));
  const created = await service.createCatalogItem('agents', agent('agent-1', ['skill-a', 'missing']));
  assert.deepEqual(created.linkedSkills, [{ id: 'skill-a', name: '评分采集' }]);
  assert.equal('linkedSkills' in (await service.listCatalog('agents')).agents[0], false);

  await service.createCatalogItem('kb-docs', {
    id: 'doc-1', title: '手册', desc: '', collection: 'c', type: 'pdf', size: '1kb', pages: 2,
    clearance: 'internal', indexed: false, chunks: 0, author: 't', tags: [], updatedAt: '2026-10-30',
  });
  await service.createCatalogItem('automations', {
    id: 'auto-1', name: '早报', desc: '', agentId: 'agent-1', skillIds: ['skill-a'],
    schedule: '0 9 * * *', enabled: true, lastRun: '',
  });
  assert.equal((await service.listCatalog('kb-docs')).kbDocs[0].id, 'doc-1');
  assert.deepEqual((await service.getCatalogItem('automations', 'auto-1')).skillIds, ['skill-a']);
  assert.deepEqual(await service.deleteCatalogItem('automations', 'auto-1'), { ok: true });
  await assert.rejects(() => service.getCatalogItem('automations', 'auto-1'), /catalog_not_found/);
});

test('PUT /tools 整份替换并标记已初始化，GET /marketplace 的 tools 来自工具表', async () => {
  const service = new PersistenceService(prisma);
  const saved = await service.putGlobalTools({ tools: [tool('tool-b'), tool('tool-a'), tool('tool-b')] });
  assert.deepEqual(saved.tools.map((item) => item.id), ['tool-b', 'tool-a'], '重复 id 只保留第一条');
  assert.equal(saved.initialized, true);
  const marketplace = await service.getMarketplace(WS);
  assert.deepEqual(marketplace.tools.map((item) => item.id), ['tool-b', 'tool-a']);
});

test('Excel 新建在全目录按展示名称查重，并发同名只新增一个草稿', async () => {
  const service = new PersistenceService(prisma);
  const actor = { name: '运营', role: 'capability_ops' };
  const importRow = body => service.createSkillFromSheet(body, actor, 'member-a');
  await service.createCatalogItem('skills', skill('skill-data-analysis', {
    name: 'Legacy Data Analysis', visibility: 'private', publisherUserId: 'other',
  }));
  await assert.rejects(importRow({ name: '多源数据分析' }), /该 Skill 名称已存在/);
  const attempts = await Promise.allSettled([
    importRow({ name: 'Résumé', version: '1.2.0', published: true, packageBlob: { id: 'forged' } }),
    importRow({ name: ' Re\u0301sume\u0301 ', version: '1.2.0' }),
  ]);
  assert.equal(attempts.filter(value => value.status === 'fulfilled').length, 1);
  assert.match(attempts.find(value => value.status === 'rejected').reason.message, /该 Skill 名称已存在/);
  const saved = attempts.find(value => value.status === 'fulfilled').value;
  assert.equal(saved.name, 'Résumé');
  assert.equal(saved.version, '1.2.0');
  assert.equal(saved.published, false);
  assert.equal(saved.packageBlob, undefined);
  assert.equal(saved.publisherUserId, 'member-a');
  assert.equal(await prisma.skill.count(), 2);
});

test('Excel 新建草稿默认不精选，刷新市场后仍保留表格选择', async () => {
  const service = new PersistenceService(prisma);
  const actor = { name: '运营', role: 'capability_ops' };
  const cases = [
    { row: { name: '未填精选' }, featured: false },
    { row: { name: '明确不精选', featuredInMssMarket: false }, featured: false },
    { row: { name: '明确精选', featuredInMssMarket: true }, featured: true },
  ];
  for (const { row, featured } of cases) {
    const saved = await service.createSkillFromSheet(row, actor, 'member-a');
    assert.equal(saved.featuredInMssMarket, featured);
  }
  const { skills } = await service.getMarketplace(WS);
  for (const { row, featured } of cases) {
    const item = skills.find(skill => skill.name === row.name);
    assert.equal(item.featuredInMssMarket, featured);
    assert.equal((await service.getCatalogItem('skills', item.id)).featuredInMssMarket, featured);
  }
});
