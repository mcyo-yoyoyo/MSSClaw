import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer, type ViteDevServer } from 'vite';

let vite: ViteDevServer;
let orgAxis: typeof import('../src/domain/orgAxisTags.ts');
let orgTax: typeof import('../src/domain/orgTaxonomy.ts');
let deptOrder: typeof import('../src/features/org/orgDeptOrder.ts');

before(async () => {
  vite = await createServer({
    configFile: './vite.react.config.ts',
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  orgAxis = await vite.ssrLoadModule('/src/domain/orgAxisTags.ts') as typeof orgAxis;
  orgTax = await vite.ssrLoadModule('/src/domain/orgTaxonomy.ts') as typeof orgTax;
  deptOrder = await vite.ssrLoadModule('/src/features/org/orgDeptOrder.ts') as typeof deptOrder;
});

after(() => vite.close());

test('侧边栏领域与区域选项直接来自后台启用字典，保留后台排序且支持新增/改名/停用', () => {
  const backendDepts = [
    { id: 'legal', label: '法务合规' },
    { id: 'finance', label: '财经' },
    { id: 'gtm', label: 'GTM 战略' },
  ];
  const backendRegions = [
    { id: 'europe', label: '欧洲大区' },
    { id: 'hq', label: '机关总部' },
    { id: 'nordic', label: '北欧' },
  ];

  orgTax.setOrgTaxonomy(backendDepts, backendRegions);

  const affiliation = { deptIds: ['gtm'], regionId: 'hq' };
  // 严格保持后台 sort 顺序，不按硬编码列表或拼音重排，也不遗漏新增项
  assert.deepEqual(
    orgAxis.getScopedDeptFilterOptions(affiliation, 'super_admin', backendDepts),
    ['legal', 'finance', 'gtm'],
  );
  assert.deepEqual(
    orgAxis.getScopedRegionFilterOptions(affiliation, 'super_admin', backendRegions),
    ['europe', 'hq', 'nordic'],
  );

  // 卡片组织轴标签同样识别后台新增与改名后的领域/区域
  const tags = orgAxis.getSkillOrgAxisTags({
    id: 'custom-skill',
    ownerDeptIds: ['legal'],
    ownerRegionId: 'nordic',
  });
  assert.deepEqual(tags, [
    { axis: 'region', id: 'nordic', label: '北欧' },
    { axis: 'dept', id: 'legal', label: '法务合规' },
  ]);

  // 后台停用某部门后，已选中该停用项会被 clamp 自动清除
  const clamped = orgAxis.clampOrgPerspectiveSelection(
    { global: [], dept: ['retired-dept', 'legal'], region: ['retired-region', 'europe'] },
    affiliation,
    'super_admin',
    { depts: backendDepts, regions: backendRegions },
  );
  assert.deepEqual(clamped, { global: [], dept: ['legal'], region: ['europe'] });
});

test('部门拖拽排序纯函数：跨行拖动重算连续 sort，只输出实际发生变化的更新项', () => {
  const list = [
    { id: 'gtm', name: 'GTM', enabled: true, sort: 0 },
    { id: 'mkt', name: 'MKT', enabled: true, sort: 1 },
    { id: 'hr', name: 'HR', enabled: true, sort: 2 },
    { id: 'legal', name: '法务', enabled: true, sort: 3 },
  ];

  // 把最后一项拖到第 1 位（3 -> 0）
  const up = deptOrder.reorderDictionaryEntries(list, 3, 0);
  assert.deepEqual(up.next.map((item) => [item.id, item.sort]), [
    ['legal', 0],
    ['gtm', 1],
    ['mkt', 2],
    ['hr', 3],
  ]);
  assert.deepEqual(up.updates, [
    { id: 'legal', sort: 0 },
    { id: 'gtm', sort: 1 },
    { id: 'mkt', sort: 2 },
    { id: 'hr', sort: 3 },
  ]);

  // 把第 2 项拖到第 3 位（1 -> 2）：首尾 sort 未变，不产生冗余更新
  const swapMiddle = deptOrder.reorderDictionaryEntries(list, 1, 2);
  assert.deepEqual(swapMiddle.next.map((item) => item.id), ['gtm', 'hr', 'mkt', 'legal']);
  assert.deepEqual(swapMiddle.updates, [
    { id: 'hr', sort: 1 },
    { id: 'mkt', sort: 2 },
  ]);

  // 原位释放或越界索引：不改变顺序也不触发任何更新
  assert.deepEqual(deptOrder.reorderDictionaryEntries(list, 2, 2).updates, []);
  assert.deepEqual(deptOrder.reorderDictionaryEntries(list, -1, 2).updates, []);
  assert.deepEqual(deptOrder.reorderDictionaryEntries(list, 0, 99).updates, []);
});
