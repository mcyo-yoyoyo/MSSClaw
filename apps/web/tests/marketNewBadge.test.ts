import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { MarketShelfCard } from '../src/domain/marketShelf.ts';
import type { PortalCasePreviewFile } from '../src/domain/prototype/portalContent.ts';
import type { UploadedPackageRef } from '../src/domain/prototype/types.ts';

let vite: ViteDevServer;
let isNewAsset: (
  asset: { createdAt?: string; contentUpdatedAt?: string; updatedAt?: string },
  now?: number,
) => boolean;
let isNewSkillCard: (
  asset: { createdAt?: string; contentUpdatedAt?: string },
  now?: number,
) => boolean;
let resolveSkillContentUpdatedAt: (
  previous: { packageBlob?: UploadedPackageRef; caseAttachments?: PortalCasePreviewFile[]; contentUpdatedAt?: string } | undefined,
  next: { packageBlob?: UploadedPackageRef; caseAttachments?: PortalCasePreviewFile[]; contentUpdatedAt?: string },
  nowIso: string,
) => string | undefined;
let skillCreatedMonthKey: (skill: { createdAt?: string; updatedAt?: string }) => string | null;
let Card: ComponentType<{ card: MarketShelfCard; showHot?: boolean; onOpen: () => void }>;

before(async () => {
  vite = await createServer({
    configFile: './vite.react.config.ts',
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  ({
    isNewAsset,
    isNewSkillCard,
    resolveSkillContentUpdatedAt,
    skillCreatedMonthKey,
  } = await vite.ssrLoadModule('/src/domain/contentBadges.ts'));
  ({ MarketShelfCard: Card } = await vite.ssrLoadModule('/src/components/market/MarketShelfCard.tsx'));
});

after(async () => { await vite?.close(); });

const now = Date.parse('2026-10-26T12:00:00Z');
const recent = '2026-10-25T12:00:00Z';
const old = '2026-09-01T12:00:00Z';

test('创建或更新任一在最近 14 天内即为 NEW，含第 14 天边界', () => {
  assert.equal(isNewAsset({ createdAt: recent, updatedAt: old }, now), true);
  assert.equal(isNewAsset({ createdAt: old, updatedAt: recent }, now), true);
  assert.equal(isNewAsset({ createdAt: old, contentUpdatedAt: recent }, now), true);
  assert.equal(isNewAsset({ createdAt: '2026-10-12T12:00:00Z' }, now), true);
  assert.equal(isNewAsset({ updatedAt: '2026-10-12T11:59:59.999Z' }, now), false);
  assert.equal(isNewAsset({ createdAt: old, updatedAt: old }, now), false);
});

test('Skill NEW 仅认 createdAt 与 contentUpdatedAt，忽略基础字段 updatedAt', () => {
  assert.equal(isNewSkillCard({ createdAt: recent }, now), true);
  assert.equal(isNewSkillCard({ createdAt: old, contentUpdatedAt: recent }, now), true);
  assert.equal(
    isNewSkillCard({ createdAt: old, contentUpdatedAt: old } as { createdAt?: string; contentUpdatedAt?: string }, now),
    false,
  );
  assert.equal(
    isNewSkillCard({ createdAt: old, updatedAt: recent } as { createdAt?: string; contentUpdatedAt?: string }, now),
    false,
  );
});

test('resolveSkillContentUpdatedAt 仅在技能包或案例文件新增/替换时刷新时间戳', () => {
  const pkgV1: UploadedPackageRef = {
    id: 'blob-pkg-1',
    url: '/api/v1/blobs/blob-pkg-1',
    name: 'skill-v1.zip',
    size: 1024,
    uploadedAt: old,
  };
  const pkgV2: UploadedPackageRef = {
    id: 'blob-pkg-2',
    url: '/api/v1/blobs/blob-pkg-2',
    name: 'skill-v2.zip',
    size: 2048,
    uploadedAt: recent,
  };
  const caseV1: PortalCasePreviewFile = {
    blobId: 'blob-case-1',
    url: '/api/v1/blobs/blob-case-1',
    name: 'case-1.pdf',
    size: 512,
    mime: 'application/pdf',
  };
  const caseV2: PortalCasePreviewFile = {
    blobId: 'blob-case-2',
    url: '/api/v1/blobs/blob-case-2',
    name: 'case-2.pptx',
    size: 768,
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  };

  // 只改基础字段（包和案例文件未变）保留原 contentUpdatedAt
  assert.equal(
    resolveSkillContentUpdatedAt(
      { packageBlob: pkgV1, caseAttachments: [caseV1], contentUpdatedAt: old },
      { packageBlob: pkgV1, caseAttachments: [caseV1] },
      recent,
    ),
    old,
  );
  // 替换技能包时更新
  assert.equal(
    resolveSkillContentUpdatedAt(
      { packageBlob: pkgV1, caseAttachments: [caseV1], contentUpdatedAt: old },
      { packageBlob: pkgV2, caseAttachments: [caseV1] },
      recent,
    ),
    recent,
  );
  // 新增案例附件时更新
  assert.equal(
    resolveSkillContentUpdatedAt(
      { packageBlob: pkgV1, caseAttachments: [caseV1], contentUpdatedAt: old },
      { packageBlob: pkgV1, caseAttachments: [caseV1, caseV2] },
      recent,
    ),
    recent,
  );
  // 仅删除旧附件或清空包，不视为内容上新，保留原时间
  assert.equal(
    resolveSkillContentUpdatedAt(
      { packageBlob: pkgV1, caseAttachments: [caseV1], contentUpdatedAt: old },
      { packageBlob: pkgV1, caseAttachments: [] },
      recent,
    ),
    old,
  );
  // 新建无包无案例文件时不写 contentUpdatedAt
  assert.equal(resolveSkillContentUpdatedAt(undefined, {}, recent), undefined);
  // 新建带包时写入 contentUpdatedAt
  assert.equal(resolveSkillContentUpdatedAt(undefined, { packageBlob: pkgV1 }, recent), recent);
});

test('skillCreatedMonthKey 严格只读 createdAt，绝不回退到 updatedAt', () => {
  assert.equal(skillCreatedMonthKey({ createdAt: '2026-10-25T12:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }), '2026-10');
  assert.equal(skillCreatedMonthKey({ createdAt: undefined, updatedAt: '2026-12-01T00:00:00Z' }), null);
  assert.equal(skillCreatedMonthKey({ createdAt: '—', updatedAt: '2026-12-01T00:00:00Z' }), null);
});

test('缺失、无效和未来时间不标 NEW，有效的另一字段仍可命中', () => {
  for (const asset of [{}, { createdAt: '' }, { updatedAt: 'invalid' }, { createdAt: '2026-10-27' }]) {
    assert.equal(isNewAsset(asset, now), false);
  }
  assert.equal(isNewAsset({ createdAt: 'invalid', updatedAt: recent }, now), true);
  assert.equal(isNewAsset({ createdAt: recent, updatedAt: '2026-10-27' }, now), true);
  assert.equal(isNewAsset({ updatedAt: '2026-10-26T08:00:00-04:00' }, now), true);
});

function renderCard(patch: Partial<MarketShelfCard>, showHot = false): string {
  const card: MarketShelfCard = {
    id: 'badge-test', kind: 'projects', assetType: 'skill', title: '测试技能',
    description: '测试说明', icon: 'fa-cube', badges: [], featured: false,
    heat: 0, hasHowto: false, primaryAction: 'detail', scopeBadge: 'public',
    ...patch,
  };
  return renderToStaticMarkup(createElement(Card, { card, showHot, onOpen: () => {} }));
}

test('Skill 卡片仅在 createdAt/contentUpdatedAt 有效时展示 NEW，仅改基础字段 updatedAt 不展示', () => {
  const fresh = new Date().toISOString();
  const skillMetaOnly = renderCard({ assetType: 'skill', createdAt: old, updatedAt: fresh }, true);
  assert.doesNotMatch(skillMetaOnly, />NEW<|>\s+NEW\s+</);
  assert.match(skillMetaOnly, />HOT<|>\s+HOT\s+</);

  const skillContentUpdated = renderCard({ assetType: 'skill', createdAt: old, contentUpdatedAt: fresh }, true);
  assert.match(skillContentUpdated, />NEW<|>\s+NEW\s+</);
  assert.match(skillContentUpdated, />HOT<|>\s+HOT\s+</);
  assert.match(skillContentUpdated, /aria-label="最近 14 天内创建或更新技能包\/案例文件"/);
  assert.match(skillContentUpdated, /class="[^"]*top-7[^"]*"[^>]*>公开</);
});

test('Agent 的 NEW 与 HOT 可同时渲染，权限标签下移', () => {
  const html = renderCard({ assetType: 'agent', updatedAt: new Date().toISOString() }, true);
  assert.match(html, />NEW<|>\s+NEW\s+</);
  assert.match(html, />HOT<|>\s+HOT\s+</);
  assert.match(html, /aria-label="最近 14 天内创建或更新"/);
  assert.match(html, /class="[^"]*top-7[^"]*"[^>]*>公开</);
});

test('普通区也显示 NEW，旧记录和工具卡不显示，原 HOT 保留', () => {
  const fresh = new Date().toISOString();
  assert.match(renderCard({ createdAt: fresh }), />NEW<|>\s+NEW\s+</);
  assert.doesNotMatch(renderCard({ createdAt: fresh }), />HOT<|>\s+HOT\s+</);
  for (const patch of [{}, { contentUpdatedAt: old }, { updatedAt: fresh }, { kind: 'external' as const, assetType: 'tool' as const, createdAt: fresh }]) {
    const html = renderCard(patch, true);
    assert.doesNotMatch(html, />NEW<|>\s+NEW\s+</);
    assert.match(html, />HOT<|>\s+HOT\s+</);
  }
});
