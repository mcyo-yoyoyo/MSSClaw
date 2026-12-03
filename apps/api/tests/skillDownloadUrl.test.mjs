import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { createTestDatabase } from './helpers/pgTestDatabase.mjs';
import { createAsset, updateAsset, readAsset, readAssets } from '../dist/persistence/asset-catalog.js';
import { PersistenceService } from '../dist/persistence/persistence.service.js';
import { CatalogController } from '../dist/persistence/catalog.controller.js';
let database, prisma;
before(async () => { database = await createTestDatabase('skill_download_url'); prisma = new PrismaClient({ datasourceUrl: database.url }); });
after(async () => { await prisma?.$disconnect(); await database?.drop(); });
const skill = { id: 'download-test', name: 'Download', desc: '', category: 'office', command: '/download', author: 'test', version: '1', connector: '', published: false, icon: 'fa-cube', tags: [] };
test('download URL survives save/read, rejects unsafe URL, clears, and accepts legacy skills', async () => {
  const create = raw => prisma.$transaction(tx => createAsset(tx, 'skill', raw));
  const update = raw => prisma.$transaction(tx => updateAsset(tx, 'skill', skill.id, raw));
  await create({ ...skill, downloadUrl: ' https://intranet/download ' });
  assert.equal((await readAsset(prisma, 'skill', skill.id)).downloadUrl, 'https://intranet/download');
  for (const downloadUrl of ['javascript:alert(1)', '//host/path', 'https://user:pass@host', 'https://' + 'a'.repeat(2048)]) {
    await assert.rejects(update({ ...skill, downloadUrl }), /downloadUrl/);
  }
  assert.equal((await readAsset(prisma, 'skill', skill.id)).downloadUrl, 'https://intranet/download');
  await update({ ...skill, downloadUrl: '' });
  assert.equal((await readAsset(prisma, 'skill', skill.id)).downloadUrl, undefined);
  await update(skill);
  assert.equal((await readAsset(prisma, 'skill', skill.id)).downloadUrl, undefined);
});

test('逐版本保存、读取和清空下载设置；无效配置整单回滚', async () => {
  const id = 'version-downloads';
  const service = new PersistenceService(prisma);
  const record = { ...skill, id, published: true, versions: [{ version: '0.9', status: 'retired' }] };
  const versionDownloads = [
    { version: '1', url: 'https://intranet/current' },
    { version: '0.9', hidden: true },
  ];
  const row = await service.createCatalogItem('skills', {
    ...record, downloadUrl: 'https://intranet/main', versionDownloads: [
      { version: '1', url: ' https://intranet/current ', hidden: false }, versionDownloads[1],
    ],
  });
  assert.deepEqual(row.versionDownloads, versionDownloads);
  assert.deepEqual((await readAsset(prisma, 'skill', id)).versionDownloads, versionDownloads);
  for (const invalid of [
    'bad', [{}], [{ version: '1', hidden: 1 }], [{ version: 'v ' }], [{ version: '1', url: 42 }],
    [{ version: '1', download: true }], [{ version: '1', url: 'javascript:alert(1)' }],
    [{ version: '1', url: 'https://user:pass@host' }], [{ version: '1' }, { version: ' V 1 ' }],
  ]) {
    await assert.rejects(service.updateCatalogItem('skills', id, { ...record, versionDownloads: invalid }), /invalid_skill/);
  }
  assert.deepEqual((await readAsset(prisma, 'skill', id)).versionDownloads, versionDownloads);
  const cleared = await service.updateCatalogItem('skills', id, {
    ...row, versionDownloads: [{ version: '1', url: ' ' }, { version: '0.9', hidden: false }],
  });
  assert.equal(cleared.versionDownloads, undefined);
  assert.equal(cleared.downloadUrl, 'https://intranet/main');
  assert.deepEqual(cleared.versions, record.versions);
});

test('版本下载设置要求 Skill 编辑权限，普通成员仍可回写相同配置', async () => {
  const service = new PersistenceService(prisma);
  const member = { id: 'alice', platformRole: 'business_user', regionId: null, deptIds: [] };
  const actor = { id: member.id, name: 'Alice', role: member.platformRole };
  const controller = new CatalogController(service, { me: async () => ({ ok: true, user: member }) }, prisma);
  const record = { ...skill, id: 'version-permissions', publisherUserId: member.id };
  const versionDownloads = [{ version: '1', hidden: true }];
  await service.createCatalogItem('skills', record);
  const before = await readAssets(prisma, 'skill');
  const next = before.map(row => row.id === record.id ? { ...row, versionDownloads } : row);
  await assert.rejects(service.putMarketplace('test', { skills: next }, actor), /menu_forbidden:skills/);
  await assert.rejects(controller.update('skills', record.id, { ...record, versionDownloads }, 'Bearer alice'), /menu_forbidden:skills/);
  await assert.rejects(controller.create('skills', { ...record, id: 'new-draft', executionMode: 'agent', versionDownloads }, 'Bearer alice'), /menu_forbidden:skills/);
  await service.putMarketplace('test', { skills: next }, { ...actor, role: 'super_admin' });
  await service.putMarketplace('test', { skills: next }, actor);
  assert.deepEqual((await readAsset(prisma, 'skill', record.id)).versionDownloads, versionDownloads);
});

test('两个管理员同时保存同一版本下载设置，仅写入先获得锁的一份', async () => {
  const service = new PersistenceService(prisma);
  const id = 'download-conflict';
  const saved = await service.createCatalogItem('skills', { ...skill, id, updatedAt: '2026-12-01T12:00:00Z' });
  const updates = await Promise.allSettled(['first', 'second'].map((name, index) =>
    service.updateCatalogItem('skills', id, {
      ...saved, expectedUpdatedAt: saved.updatedAt, updatedAt: `2026-12-02T12:00:0${index}Z`,
      versionDownloads: [{ version: saved.version, url: `https://intranet/${name}` }],
    }),
  ));
  const accepted = updates.filter(result => result.status === 'fulfilled');
  const rejected = updates.filter(result => result.status === 'rejected');
  assert.equal(accepted.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.getStatus(), 409);
  const current = await readAsset(prisma, 'skill', id);
  assert.deepEqual(current.versionDownloads, accepted[0].value.versionDownloads);
  assert.equal(current.updatedAt, accepted[0].value.updatedAt);
});
