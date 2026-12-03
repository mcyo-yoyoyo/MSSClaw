import assert from 'node:assert/strict';
import test from 'node:test';
import { skillDownloadUrl } from '../src/domain/skillDownload.ts';
import { skillDownloadVersionRows, versionDownloadSetting } from '../src/domain/skillVersionDownloads.ts';

test('download destination accepts public/internal HTTP(S), trims and falls back for absent or unsafe URLs', () => {
  for (const url of ['https://downloads.example/skill.zip', 'http://intranet/files', 'https://10.0.0.1/download']) assert.equal(skillDownloadUrl(` ${url} `), url);
  for (const url of [undefined, '', '  ', 'javascript:alert(1)', '//host/file', 'https://user:pass@host/file', 'invalid', 'https://' + 'a'.repeat(2048)]) assert.equal(skillDownloadUrl(url), null);
});


const currentPackage = { id: 'pkg-2', url: '/pkg-2', name: 'v2.zip', size: 10, uploadedAt: '2026-12-02' };

test('未归档的当前版本仍可配置下载，历史版本不会借用当前包', () => {
  const history = [{ version: '1', status: 'active' as const }];
  const rows = skillDownloadVersionRows({ version: '2', packageBlob: currentPackage, versions: history });
  assert.deepEqual(rows.map(row => [row.version, row.packageBlob?.id]), [['2', 'pkg-2'], ['1', undefined]]);
  assert.deepEqual(history, [{ version: '1', status: 'active' }]);
});

test('版本前缀和大小写不影响归档与下载配置的匹配', () => {
  const versions = [{ version: 'v2', status: 'active' as const }];
  const rows = skillDownloadVersionRows({ version: '2', packageBlob: currentPackage, versions });
  assert.deepEqual(rows.map(row => [row.version, row.packageBlob?.id]), [['v2', 'pkg-2']]);
  const settings = { versionDownloads: [{ version: ' V2 ', hidden: true }, { version: '1', url: 'https://example.org/archive.zip' }] };
  assert.equal(versionDownloadSetting(settings, 'v2')?.hidden, true);
  assert.equal(versionDownloadSetting(settings, 'v1')?.url, 'https://example.org/archive.zip');
  assert.equal(versionDownloadSetting(settings, 'v3'), undefined);
});
