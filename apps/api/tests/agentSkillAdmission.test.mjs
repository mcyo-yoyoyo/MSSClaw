/**
 * [INPUT]: 临时 PostgreSQL、标准 Skill 包和内存文件存储。
 * [OUTPUT]: 验证版本快照、任务归属和事务内的最终回答。
 * [POS]: 覆盖目录写入到运行状态接口的跨模块协议。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { PrismaClient } from '@prisma/client';
import { zipSync, strToU8 } from 'fflate';
import { SkillRunService } from '../dist/skill-worker/skill-run.service.js';
import { CatalogController } from '../dist/persistence/catalog.controller.js';
import { SkillRunsController } from '../dist/executions/skill-runs.controller.js';
import { SkillRunLauncher } from '../dist/executions/skill-run-launcher.js';
import { PersistenceService } from '../dist/persistence/persistence.service.js';
import { createTestDatabase } from './helpers/pgTestDatabase.mjs';

test('仅成员可见的版本包入队，取消和终态不会暴露其他运行的答案', async () => {
  const db = await createTestDatabase('agent_admission');
  const prisma = new PrismaClient({ datasourceUrl: db.url });
  const restore = process.env.SKILL_AGENT_EXECUTION_ENABLED;
  process.env.SKILL_AGENT_EXECUTION_ENABLED = 'true';
  try {
    const first = '1'.repeat(32), second = '2'.repeat(32);
    const bytes = Buffer.from(zipSync({
      'SKILL.md': strToU8('---\nname: report\ndescription: Summarize reports.\n---\nRead the input and summarize it.'),
    }));
    const blobs = {
      async get(id) {
        assert.ok([first, second].includes(id));
        return { meta: { name: 'report.zip', size: bytes.length }, stream: Readable.from([bytes]) };
      },
    };
    const catalog = new PersistenceService(prisma, blobs);
    const runs = new SkillRunService(prisma);
    const launcher = new SkillRunLauncher(runs, blobs, catalog);
    const member = { id: 'alice', regionId: null, deptIds: [], platformRole: 'business_user' };
    await catalog.createCatalogItem('skills', {
      id: 'report', version: '2', name: 'Report', author: 'author', desc: '', category: 'office', command: '/report',
      connector: '', published: true, callable: true, icon: 'fa-cube', tags: [],
      publisherUserId: member.id, visibility: 'private', executionMode: 'agent', packageBlob: { id: second },
      versions: [
        { version: '1', status: 'active', executionMode: 'agent', packageBlob: { id: first } },
        { version: '2', status: 'retired' },
        { version: 'draft', status: 'draft', executionMode: 'agent', packageBlob: { id: first } },
      ],
    });
    const stored = await catalog.getCatalogItem('skills', 'report', member);
    const actor = { id: member.id, name: 'Alice', role: member.platformRole };
    for (const changes of [
      { visibility: 'org' }, { published: false }, { packageBlob: { id: first } }, { callable: false },
      { versions: [] }, { versions: [{ version: 'draft', status: 'active', executionMode: 'agent', packageBlob: { id: first } }] },
      { executionMode: 'prompt', versions: [] },
    ]) {
      await assert.rejects(catalog.putMarketplace('test', { skills: [{ ...stored, ...changes }] }, actor), /menu_forbidden:skills:edit/);
    }
    await assert.rejects(catalog.putMarketplace('test', { skills: [] }, actor), /menu_forbidden:skills:edit/);
    const draft = { ...stored, id: 'my-draft', published: false };
    const writer = new CatalogController(catalog, { me: async () => ({ ok: true, user: member }) }, prisma);
    await writer.create('skills', draft, 'Bearer alice');
    await assert.rejects(writer.create('skills', { ...draft, published: true }, 'Bearer alice'), /menu_forbidden:skills/);
    await catalog.putMarketplace('test', { skills: [stored, draft] }, actor);
    await assert.rejects(catalog.putMarketplace('test', { skills: [stored, { ...draft, published: true }] }, actor), /menu_forbidden:skills:edit/);
    await assert.rejects(catalog.putMarketplace('test', { skills: [stored] }, { ...actor, id: 'bob' }), /menu_forbidden:skills:edit/);
    await catalog.putMarketplace('test', { skills: [stored] }, actor);
    const input = { skillId: 'report', version: '1', task: ' Summarize ' };
    await assert.rejects(launcher.create(input, { ...member, platformRole: 'viewer' }), /menu_forbidden:task/);
    await assert.rejects(launcher.create(input, { ...member, platformRole: 'no-grants' }), /menu_forbidden:task/);
    await assert.rejects(launcher.create(input, { ...member, id: 'bob' }), /catalog_not_found/);
    await assert.rejects(launcher.create({ ...input, version: 'draft' }, member), /skill_version_not_published/);
    await assert.rejects(launcher.create({ ...input, task: ' ' }, member), /agent_task_required/);
    await assert.rejects(launcher.create({ ...input, version: '3' }, member), /skill_version_not_found/);
    await assert.rejects(launcher.create({ ...input, inputBlobIds: ['3'.repeat(32)] }, member), /input_blob_not_owned/);
    await assert.rejects(launcher.create({ ...input, version: undefined }, member), /skill_version_not_published/);
    const created = await launcher.create({ ...input, memberId: 'bob', executionMode: 'script', packageBlob: { id: second } }, member);
    assert.equal(created.memberId, member.id);
    assert.equal(created.skillVersion, '1');
    assert.equal(created.executionMode, 'agent');
    assert.deepEqual(created.packageBlob, { id: first });
    assert.equal(created.task, 'Summarize');
    const controller = new SkillRunsController(runs, { me: async () => ({ ok: true, user: member }) }, blobs, launcher);
    await prisma.skillRun.update({ where: { id: created.id }, data: { packageBlob: { id: first, deleteToken: 'legacy' } } });
    const publicResult = await controller.get(created.id, 'Bearer example');
    assert.equal('packageBlob' in publicResult, false);
    assert.equal('lockedBy' in publicResult, false);
    assert.equal((await runs.claim('worker')).id, created.id);
    await runs.finish(created.id, 'succeeded', undefined, [], 'worker', false, 'Done');
    assert.equal((await runs.owned(created.id, member.id)).answer, 'Done');
    const events = await runs.events(created.id, member.id);
    assert.equal(events.at(-1).payload.answer, 'Done');
    await assert.rejects(runs.owned(created.id, 'bob'), /skill_run_not_found/);
    const cancelled = await launcher.create(input, member);
    await runs.claim('worker');
    await runs.cancel(cancelled.id, member.id);
    await runs.finish(cancelled.id, 'succeeded', undefined, [], 'worker', false, 'Late answer');
    const last = await runs.owned(cancelled.id, member.id);
    assert.equal(last.status, 'cancelled');
    assert.equal(last.answer, null);
  } finally {
    if (restore === undefined) delete process.env.SKILL_AGENT_EXECUTION_ENABLED;
    else process.env.SKILL_AGENT_EXECUTION_ENABLED = restore;
    await prisma.$disconnect();
    await db.drop();
  }
});
