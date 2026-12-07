/**
 * [INPUT]: 读取本次运行的 UTF-8 评论 CSV 或 XLSX 附件。
 * [OUTPUT]: summarizeReviews 生成站点指标与报表。summarizeWorkbook 生成列统计与行列数。
 * [POS]: 原生 Worker 内置的离线表格工具，只处理传入的字节。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import * as XLSX from 'xlsx';
import { NATIVE_TABLE_MAX_BYTES as MAX_INPUT_BYTES, unpackZip } from './package';

const MAX_ROWS = 10001;
const MAX_COLUMNS = 256;
const MAX_CELLS = 250000;
type Value = string | number | boolean;

function resultBook(sheet: XLSX.WorkSheet, title: string): Buffer {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, title);
  return XLSX.write(book, { bookType: 'xlsx', type: 'buffer', compression: true });
}

function* csvRows(text: string): Generator<string[]> {
  let row: string[] = [], field = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === '"') {
      if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (!quoted && (ch === ',' || ch === '\r' || ch === '\n')) {
      row.push(field);
      if (row.length > MAX_COLUMNS) throw new Error('CSV 列数超过限制');
      field = ''; closed = false;
      if (ch !== ',') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        if (row.length !== 1 || row[0] !== '') yield row;
        row = [];
      }
    } else if (!quoted && ch === '"' && field === '' && !closed) {
      quoted = true;
    } else {
      if (closed || (!quoted && ch === '"')) throw new Error('CSV 引号格式错误');
      field += ch;
    }
    if (field.length > 32767) throw new Error('CSV 字段超过长度限制');
  }
  if (quoted) throw new Error('CSV 引号未闭合');
  if (row.length || field || closed) {
    if (row.length >= MAX_COLUMNS) throw new Error('CSV 列数超过限制');
    yield [...row, field];
  }
}

// 两位小数的精确中点只能是奇数个 1/8。沿用评论脚本的偶数舍入。
function roundTwo(value: number) {
  return (value * 8) % 2 === 1 ? Math.round(value * 50) / 50 : Number(value.toFixed(2));
}

export function summarizeReviews(csv: Buffer) {
  if (csv.length > MAX_INPUT_BYTES) throw new Error('CSV 超过 4 MiB');
  const rows = csvRows(new TextDecoder('utf-8', { fatal: true }).decode(csv));
  const headers: string[] = rows.next().value ?? [];
  const siteColumn = headers.indexOf('site'), ratingColumn = headers.indexOf('rating');
  if (siteColumn < 0 || ratingColumn < 0) throw new Error('CSV 缺少 site 或 rating 列');
  const totals = new Map<string, { count: number; stars: number; negative: number }>();
  let rowNumber = 1;
  for (const row of rows) {
    if (++rowNumber > MAX_ROWS) throw new Error('CSV 超过 10000 条评论');
    const site = row[siteColumn]?.trim(), rating = row[ratingColumn]?.trim();
    if (!site || !/^[1-5]$/.test(rating ?? '')) throw new Error(`第 ${rowNumber} 条记录需要站点和 1 到 5 的整数评分`);
    if (site.length > 120) throw new Error('站点名称超过 120 字符');
    const total = totals.get(site) ?? { count: 0, stars: 0, negative: 0 };
    total.count++; total.stars += Number(rating);
    if (Number(rating) <= 2) total.negative++;
    totals.set(site, total);
    if (totals.size > 1000) throw new Error('站点超过 1000 个');
  }
  if (!totals.size) throw new Error('CSV 没有评论记录');
  const output: Value[][] = [['站点', '评论数', '均星', '差评数', '差评率']];
  const summary = [...totals.keys()].sort().map(site => {
    const { count, stars, negative } = totals.get(site)!;
    const mean = roundTwo(stars / count);
    output.push([site, count, mean, negative, negative / count]);
    return { site, count, mean, negative, negative_pct: roundTwo(100 * negative / count) };
  });
  const sheet = XLSX.utils.aoa_to_sheet(output);
  for (let row = 2; row <= output.length; row++) sheet[`E${row}`].z = '0.00%';
  return { workbook: resultBook(sheet, '评论汇总'), summary };
}

function checkRange(ref: string) {
  if (!/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/.test(ref)) throw new Error('工作表范围无效');
  const { e } = XLSX.utils.decode_range(ref);
  if (e.r >= MAX_ROWS || e.c >= MAX_COLUMNS || (e.r + 1) * (e.c + 1) > MAX_CELLS) {
    throw new Error('工作表超过 10000 行数据、256 列或 250000 个单元格');
  }
}

// 按工作簿顺序选择第一张表。只接收工作簿内标准路径的工作表关系。
function firstWorksheetPart(files: Map<string, Buffer>): string {
  const workbook = files.get('xl/workbook.xml'), relationships = files.get('xl/_rels/workbook.xml.rels');
  if (!files.has('[Content_Types].xml') || !workbook || !relationships) throw new Error('需要 XLSX 工作簿');
  if (workbook.length + relationships.length > 512 * 1024) throw new Error('工作簿目录过大');
  const sheet = /<(?:\w+:)?sheet\s[^<>]*>/i.exec(workbook.toString('utf8'))?.[0] ?? '';
  const id = /\s[\w.-]+:id=["']([^"']+)["']/.exec(sheet)?.[1];
  if (!id) throw new Error('首张工作表无效');
  for (const [link] of relationships.toString('utf8').matchAll(/<(?:\w+:)?Relationship\s[^<>]*>/g)) {
    if (/\sId=["']([^"']+)["']/.exec(link)?.[1] !== id) continue;
    const target = /\sTarget=["']([^"']+)["']/.exec(link)?.[1];
    const part = target?.replace(/^\/xl\//, '');
    if (part && /^worksheets\/[\w.-]+\.xml$/.test(part) && files.has(`xl/${part}`)) return `xl/${part}`;
  }
  throw new Error('首张工作表类型或路径不受支持');
}

// 只将已限额展开的首表数据、共享字符串和格式交给 SheetJS。
// 拼成单表工作簿，避免图形、批注、超链接范围和压缩包原始目录参与解析。
function firstSheet(input: Buffer): XLSX.WorkSheet {
  if (input.length > MAX_INPUT_BYTES) throw new Error('工作簿超过 4 MiB');
  const files = unpackZip(input);
  const source = files.get(firstWorksheetPart(files))!;
  const strings = files.get('xl/sharedStrings.xml'), styles = files.get('xl/styles.xml');
  if (source.length + (strings?.length ?? 0) + (styles?.length ?? 0) > 12 * 1024 * 1024) {
    throw new Error('工作表 XML 超过 12 MiB');
  }
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(source);
  const declared = /<(?:\w+:)?dimension\b[^<>]*?\bref=["']([^"']+)["']/.exec(xml);
  if (declared) checkRange(declared[1]);
  const open = /<(?:\w+:)?sheetData\b[^<>]*>/.exec(xml);
  const close = /<\/(?:\w+:)?sheetData\s*>/.exec(xml);
  if (!open || open[0].endsWith('/>') || !close || close.index < open.index) throw new Error('首张工作表为空');
  const data = xml.slice(open.index + open[0].length, close.index);
  if (/<(?:\w+:)?(?:hyperlink|col|sheetData|dimension)\b/i.test(data)) throw new Error('工作表数据格式无效');
  let cells = 0;
  for (const cell of data.matchAll(/<(?:\w+:)?c\b([^<>]*)>/g)) {
    if (++cells > MAX_CELLS) throw new Error('工作表单元格过多');
    const ref = /\br=["']([^"']+)["']/.exec(cell[1]);
    if (ref) checkRange(ref[1]);
  }

  const zip = XLSX.CFB.utils.cfb_new();
  const types: string[] = [];
  const part = (path: string, type: string, bytes: Buffer | string) => {
    XLSX.CFB.utils.cfb_add(zip, path, Buffer.from(bytes));
    types.push(`<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`);
  };
  const date1904 = /<(?:\w+:)?workbookPr\s[^<>]*?\bdate1904=["'](?:1|true)["']/.test(files.get('xl/workbook.xml')!.toString('utf8'));
  part('xl/workbook.xml', 'sheet.main', `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><workbookPr date1904="${date1904 ? 1 : 0}"/><sheets><sheet name="Data" sheetId="1"/></sheets></workbook>`);
  part('xl/worksheets/sheet1.xml', 'worksheet', `<worksheet><sheetData>${data}</sheetData></worksheet>`);
  if (strings) part('xl/sharedStrings.xml', 'sharedStrings', strings);
  if (styles) part('xl/styles.xml', 'styles', styles);
  XLSX.CFB.utils.cfb_add(zip, '[Content_Types].xml', Buffer.from(
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${types.join('')}</Types>`));
  const sanitized = XLSX.CFB.write(zip, { fileType: 'zip', type: 'buffer' });
  const book = XLSX.read(sanitized, { type: 'buffer', sheets: 0, cellText: false, cellHTML: false, cellFormula: false, cellDates: true });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet || !sheet['!ref']) throw new Error('首张工作表为空');
  checkRange(sheet['!ref']);
  return sheet;
}

const numericStats = ['mean', 'std', 'min', '25%', '50%', '75%', 'max'] as const;
type Stat = 'count' | 'unique' | 'top' | 'freq' | typeof numericStats[number];

function describe(values: Value[]): Partial<Record<Stat, Value>> {
  const count = values.length;
  if (!count) return { count };
  if (!values.every((value): value is number => typeof value === 'number')) {
    const frequency = new Map<Value, number>();
    for (const value of values) frequency.set(value, (frequency.get(value) ?? 0) + 1);
    let top = values[0], freq = 0;
    for (const [key, n] of frequency) if (n > freq) { top = key; freq = n; }
    return { count, unique: frequency.size, top, freq };
  }
  const sorted = values.sort((a, b) => a - b);
  const quantile = (q: number) => {
    const index = (count - 1) * q, floor = Math.floor(index);
    return sorted[floor] + (sorted[Math.ceil(index)] - sorted[floor]) * (index - floor);
  };
  const mean = sorted.reduce((sum, value) => sum + value, 0) / count;
  const variance = sorted.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (count - 1);
  return { count, mean, std: count > 1 ? Math.sqrt(variance) : undefined,
    min: sorted[0], '25%': quantile(0.25), '50%': quantile(0.5), '75%': quantile(0.75), max: sorted[count - 1] };
}

export function summarizeWorkbook(input: Buffer) {
  const sheet = firstSheet(input);
  const range = XLSX.utils.decode_range(sheet['!ref']!);
  const columns: { name: string; stats: Partial<Record<Stat, Value>> }[] = [];
  for (let c = 0; c <= range.e.c; c++) {
    const col = XLSX.utils.encode_col(c);
    const name = String(sheet[`${col}1`]?.v ?? `Unnamed: ${c}`);
    const values: Value[] = [];
    for (let row = 2; row <= range.e.r + 1; row++) {
      const cell = sheet[`${col}${row}`];
      if (cell?.v == null || cell.v === '' || cell.t === 'e') continue;
      if (cell.v instanceof Date) {
        // Excel 日期没有时区。保留单元格的本地年月日和时间。
        const wallTime = new Date(cell.v.getTime() - cell.v.getTimezoneOffset() * 60_000);
        values.push(wallTime.toISOString().slice(0, -1));
      } else {
        values.push(cell.v);
      }
    }
    columns.push({ name, stats: describe(values) });
  }
  const stats: Stat[] = ['count'];
  if (columns.some(col => col.stats.unique !== undefined)) stats.push('unique', 'top', 'freq');
  if (columns.some(col => col.stats.mean !== undefined || col.stats.count === 0)) stats.push(...numericStats);
  const result = XLSX.utils.aoa_to_sheet([['', ...stats], ...columns.map(({ name, stats: values }) =>
    [name, ...stats.map(stat => values[stat])])]);
  return { workbook: resultBook(result, 'Sheet1'), markdown: `# 数据汇总\n\n输入共 ${range.e.r} 行、${columns.length} 列。\n` };
}
