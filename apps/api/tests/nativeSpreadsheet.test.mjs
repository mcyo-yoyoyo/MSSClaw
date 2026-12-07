/**
 * [INPUT]: 使用 UTF-8 CSV 与内存创建的 XLSX 调用原生表格工具。
 * [OUTPUT]: 核验离线统计、首表选择、输出类型和表格上限。
 * [POS]: 保护 Windows 原生 Worker 内置表格工具的交付契约。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const { summarizeReviews, summarizeWorkbook } = require('../dist/skill-worker/native-spreadsheet');

function workbook(sheets) {
  const book = XLSX.utils.book_new();
  for (const [name, data] of sheets) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(data), name);
  return XLSX.write(book, { bookType: 'xlsx', type: 'buffer', bookSST: true });
}

test('评论 CSV 支持 BOM、引号、换行与公式样式的站点名', () => {
  const { summary, workbook } = summarizeReviews(Buffer.from('\uFEFFsite,rating,comment\r\n"中,国",1,"好评字段中可以\r\n换行"\r\n"中,国",3,"有""引号"""\r\n=SUM(A1),5,\r\n'));
  assert.deepEqual(summary, [
    { site: '=SUM(A1)', count: 1, mean: 5, negative: 0, negative_pct: 0 },
    { site: '中,国', count: 2, mean: 2, negative: 1, negative_pct: 50 },
  ]);
  const sheet = XLSX.read(workbook, { cellNF: true }).Sheets['评论汇总'];
  assert.equal(sheet.A2.t, 's'); assert.equal(sheet.A2.f, undefined);
  assert.equal(sheet.E3.v, 0.5); assert.equal(sheet.E3.z, '0.00%');
  assert.equal(summarizeReviews(Buffer.from('site,rating\n' + 'UK,1\n'.repeat(7) + 'UK,2')).summary[0].mean, 1.12);
  assert.throws(() => summarizeReviews(Buffer.from('site,rating\nUK,5.0')), /评分/);
});

test('首表按列计算样本标准差、分位数、文本频数，公式样式的文字保留原值', () => {
  const input = workbook([
    ['统计', [['评分', '站点'], [1, '=US'], [3, 'UK'], [5, '=US']]],
    ['说明', [['忽略第二张表'], [99]]],
  ]);
  const result = summarizeWorkbook(input);
  assert.equal(result.markdown, '# 数据汇总\n\n输入共 3 行、2 列。\n');
  const sheet = XLSX.read(result.workbook).Sheets.Sheet1;
  const [header, numeric, category] = XLSX.utils.sheet_to_json(sheet, { header: 1 });
  const row = values => Object.fromEntries(header.map((name, index) => [name, values[index]]));
  assert.deepEqual(row(numeric), { '': '评分', count: 3, unique: undefined, top: undefined, freq: undefined, mean: 3, std: 2, min: 1, '25%': 2, '50%': 3, '75%': 4, max: 5 });
  assert.equal(row(category).top, '=US'); assert.equal(row(category).freq, 2);
  assert.equal(sheet.D3.t, 's'); assert.equal(sheet.D3.f, undefined);
});

test('日期保留工作表中的本地时间', () => {
  const input = workbook([['日期', [['日期'], [new Date(2025, 2, 12)]]]]);
  const result = summarizeWorkbook(input);
  const sheet = XLSX.read(result.workbook).Sheets.Sheet1;
  assert.equal(sheet.D2.v, '2025-03-12T00:00:00.000');
});

test('超过表格大小限制时报告失败', () => {
  assert.throws(() => summarizeWorkbook(workbook([['宽表', [Array(257).fill('列')]]])), /256 列/);
  assert.throws(() => summarizeReviews(Buffer.alloc(4 * 1024 * 1024 + 1)), /4 MiB/);
  assert.throws(() => summarizeReviews(Buffer.from('site,rating\n"UK,4')), /引号/);
});
