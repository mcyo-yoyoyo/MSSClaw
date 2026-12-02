/**
 * [INPUT]: 读取上传原件，使用受限 ZIP 解压、PDF.js 和 Skill Hub 词表。
 * [OUTPUT]: tagAgentMaterial 返回材料标签或待复核原因。
 * [POS]: Agent 配置与案例提报共用。仅将正文片段送入模型。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { captureWorkspaceUploadContext } from '@/api/blobApi';
import { requestSkillHubTags } from '@/api/skillHubTagApi';
import { extractInspectedZipEntries, inspectPackageZip, PACKAGE_ZIP_LIMITS } from './safeZip';
import { recognizeSkillHubTags, type SkillHubTags } from './skillHubTags';

export interface AgentMaterialTags {
  hubTags?: SkillHubTags;
  tagNote?: string;
}

// 与 Skill Hub 模型提示词的正文长度一致。
const MAX_TEXT = 12_000;
const DOCUMENT_EXTENSIONS = /\.(?:md|txt|pdf|docx|pptx|xlsx|xls|csv)$/i;

async function pdfText(bytes: Uint8Array): Promise<string> {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: bytes, useSystemFonts: false });
  try {
    const document = await task.promise;
    let text = '';
    for (let i = 1; i <= Math.min(document.numPages, 100) && text.length < MAX_TEXT; i++) {
      const page = await document.getPage(i);
      const content = await page.getTextContent();
      text += content.items.map(item => 'str' in item ? item.str : '').join(' ') + '\n';
      page.cleanup();
    }
    return text.trim().slice(0, MAX_TEXT);
  } finally {
    await task.destroy();
  }
}

function paragraphText(bytes: Uint8Array): string {
  const xml = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
  if (xml.querySelector('parsererror')) throw new Error('invalid_document_xml');
  return Array.from(xml.getElementsByTagNameNS('*', 'p'), paragraph =>
    Array.from(paragraph.getElementsByTagNameNS('*', 't'), run => run.textContent).join(''),
  ).join('\n');
}

async function archiveText(bytes: Uint8Array, kind: 'docx' | 'pptx' | 'zip'): Promise<string> {
  const inspection = await inspectPackageZip(bytes);
  const paths = inspection.entries.filter(entry => {
    if (entry.isDirectory) return false;
    if (kind === 'docx') return entry.path === 'word/document.xml';
    if (kind === 'pptx') return /^ppt\/slides\/slide\d+\.xml$/i.test(entry.path);
    return !/(^|\/)__MACOSX\//.test(entry.path) && DOCUMENT_EXTENSIONS.test(entry.path);
  }).sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }));
  const selected = new Set<string>();
  let total = 0;
  for (const entry of paths) {
    if (entry.uncompressedSize > PACKAGE_ZIP_LIMITS.maxMetadataTotalBytes ||
        total + entry.uncompressedSize > PACKAGE_ZIP_LIMITS.maxTextPreviewTotalBytes) continue;
    selected.add(entry.path);
    total += entry.uncompressedSize;
  }
  const files = await extractInspectedZipEntries(bytes, inspection, selected, {
    maxSelectedFileBytes: PACKAGE_ZIP_LIMITS.maxMetadataTotalBytes,
    maxSelectedTotalBytes: PACKAGE_ZIP_LIMITS.maxTextPreviewTotalBytes,
  });
  let text = '';
  for (const path of selected) {
    if (!files[path]?.length) continue;
    const part = kind === 'zip' ? await documentText(path, files[path]) : paragraphText(files[path]);
    if (part) text += part + '\n';
    if (text.length >= MAX_TEXT) break;
  }
  return text.trim().slice(0, MAX_TEXT);
}

async function documentText(name: string, bytes: Uint8Array): Promise<string> {
  const ext = name.split('.').pop()?.toLowerCase();
  if (ext === 'pdf') return pdfText(bytes);
  if (ext === 'docx' || ext === 'pptx' || ext === 'zip') return archiveText(bytes, ext);
  if (ext === 'xlsx' || ext === 'xls') {
    if (ext === 'xlsx') {
      const archive = await inspectPackageZip(bytes);
      if (archive.totalUncompressedBytes > 32 * 1024 * 1024) throw new Error('workbook_too_large');
    }
    const XLSX = await import('xlsx');
    const book = XLSX.read(bytes, { type: 'array', sheetRows: 50 });
    let text = '';
    for (const name of book.SheetNames.slice(0, 6)) {
      const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name], { header: 1, raw: false });
      text += rows.map(row => row.slice(0, 20).join(' ')).join('\n') + '\n';
      if (text.length >= MAX_TEXT) break;
    }
    return text.trim().slice(0, MAX_TEXT);
  }
  return new TextDecoder().decode(bytes.subarray(0, MAX_TEXT * 4)).trim().slice(0, MAX_TEXT);
}

export async function tagAgentMaterial(file: File): Promise<AgentMaterialTags> {
  if (!DOCUMENT_EXTENSIONS.test(file.name) && !/\.zip$/i.test(file.name)) {
    return { tagNote: '此格式暂不支持正文识别，标签待复核。' };
  }
  const contextIsCurrent = captureWorkspaceUploadContext();
  let instructions: string;
  try {
    instructions = await documentText(file.name, new Uint8Array(await file.arrayBuffer()));
  } catch {
    return { tagNote: '材料正文读取失败，标签待复核。' };
  }
  if (!instructions) return { tagNote: '未读取到材料正文，标签待复核。' };
  if (!contextIsCurrent()) {
    return { tagNote: '工作区连接已切换，材料标签待复核。' };
  }
  try {
    return { hubTags: await requestSkillHubTags({ source: 'agent-material', instructions }) };
  } catch {
    return {
      hubTags: recognizeSkillHubTags({ instructions }, undefined, 'agent-material'),
      tagNote: '模型识别未完成，已按材料正文匹配词表，标签待复核。',
    };
  }
}
