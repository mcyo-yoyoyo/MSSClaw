/**
 * [INPUT]: 读取版本固定的 ZIP、清单和 SKILL.md。
 * [OUTPUT]: 校验入口、原生工具声明、输入类型及归档路径。
 * [POS]: 发布、入队和 Worker 共用同一包契约。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { inflateRawSync } from 'zlib';
import { mkdir, writeFile } from 'fs/promises';
import { dirname, join } from 'path';

export function safePath(value: string): boolean {
  return Boolean(value) && !value.startsWith('/') && !value.includes('\\') && !value.includes(':') && !value.includes('\0') && value.split('/').every((s) => s !== '..' && s !== '.' && s !== '');
}
const relativePath = z.string().max(240).refine(safePath, 'invalid_relative_path');
export const ManifestSchema = z.object({
  entry: relativePath,
  runtime: z.enum(['python3', 'node']),
  nativeTool: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).optional(),
  image: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/).optional(),
  timeoutSec: z.number().int().min(1).max(1800).default(120),
  memoryMb: z.number().int().min(64).max(4096).default(512),
  inputs: z.object({ extensions: z.array(z.string().regex(/^\.[a-z0-9]+$/)).min(1), maxCount: z.number().int().min(1).max(20) }),
  outputs: z.array(z.object({ pattern: relativePath.refine((v) => !v.includes('/'), 'output_must_be_top_level'), mime: z.enum(['text/markdown', 'text/plain', 'application/json', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'image/png']) })).min(1).max(20),
  platforms: z.array(z.enum(['linux', 'darwin', 'win32'])).min(1),
});
export type SkillManifest = z.infer<typeof ManifestSchema>;
export const MAX_PACKAGE_BYTES = 100 * 1024 * 1024;
export const NATIVE_TABLE_MAX_BYTES = 4 * 1024 * 1024;
export const NATIVE_TEXT_MAX_BYTES = 48000;
export const NATIVE_TEXT_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.json']);

export function nativeInputError(mode: 'agent' | 'script', extension: string, size: number) {
  if (mode === 'script' && extension !== '.xlsx') return 'Excel 汇总需要上传一个 .xlsx 文件。';
  if (mode === 'agent' && !NATIVE_TEXT_EXTENSIONS.has(extension)) return '当前原生 Agent 支持 TXT、Markdown、CSV 和 JSON 附件。';
  if (extension === '.csv' || extension === '.xlsx') {
    if (size > NATIVE_TABLE_MAX_BYTES) return '原生表格工具支持最多 4 MiB 的文件。';
  } else if (size > NATIVE_TEXT_MAX_BYTES) return '原生文本工具支持最多 48,000 字节的附件。';
}

export function requireNativeScriptTool(tool: string | undefined) {
  if (tool !== 'excel-summary') throw new Error('此版本未适配原生执行。请发布在 skill.json 中声明受支持 nativeTool 的版本。');
  return tool;
}

/** 先验证整个目录，再写文件；不支持链接、加密和 ZIP64。 */
export function unpackZip(data: Buffer): Map<string, Buffer> {
  if (data.length > MAX_PACKAGE_BYTES) throw new Error('package_too_large');
  let end = data.length - 22;
  while (end >= Math.max(0, data.length - 65557) && data.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || end < data.length - 65557) throw new Error('invalid_zip');
  const count = data.readUInt16LE(end + 10);
  if (!count || count > 1000 || data.readUInt16LE(end + 4) !== 0 || data.readUInt16LE(end + 6) !== 0) throw new Error('zip_limits');
  let offset = data.readUInt32LE(end + 16), total = 0;
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (data.readUInt32LE(offset) !== 0x02014b50) throw new Error('invalid_zip_directory');
    const flags = data.readUInt16LE(offset + 8), method = data.readUInt16LE(offset + 10);
    const compressed = data.readUInt32LE(offset + 20), size = data.readUInt32LE(offset + 24);
    const nameLength = data.readUInt16LE(offset + 28), extra = data.readUInt16LE(offset + 30), comment = data.readUInt16LE(offset + 32);
    const mode = data.readUInt32LE(offset + 38) >>> 16, local = data.readUInt32LE(offset + 42);
    const creator = data[offset + 5];
    const rawName = data.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    // 部分 Windows 打包工具使用反斜线。先统一分隔符，再校验每个路径段。
    const name = creator === 0 || creator === 10 ? rawName.replaceAll('\\', '/') : rawName;
    offset += 46 + nameLength + extra + comment;
    if (!safePath(name.replace(/\/$/, '')) || ![0, 0x8000, 0x4000].includes(mode & 0xf000) || (flags & 1)) throw new Error('unsafe_zip_entry');
    if (name.endsWith('/')) continue;
    total += size;
    if (total > MAX_PACKAGE_BYTES || files.has(name) || ![0, 8].includes(method)) throw new Error('zip_limits');
    if (data.readUInt32LE(local) !== 0x04034b50) throw new Error('invalid_zip_header');
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const bytes = data.subarray(start, start + compressed);
    const content = method === 8 ? inflateRawSync(bytes, { maxOutputLength: Math.max(1, size) }) : bytes;
    if (content.length !== size) throw new Error('zip_size_mismatch');
    files.set(name, content);
  }
  return files;
}
export function validatePackage(data: Buffer) {
  const files = unpackZip(data);
  const manifest = ManifestSchema.parse(JSON.parse(files.get('skill.json')?.toString('utf8') ?? '{}'));
  if (manifest.image && manifest.image !== sandboxImage()) throw new Error('sandbox_image_not_allowed');
  if (!files.has(manifest.entry)) throw new Error('entry_not_found');
  return { files, manifest };
}
export async function writePackageFiles(files: Map<string, Buffer>, target: string) {
  for (const [name, content] of files) {
    const path = join(target, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, { mode: 0o644, flag: 'wx' });
  }
}
export async function extractPackage(data: Buffer, target: string) {
  const validated = validatePackage(data);
  await writePackageFiles(validated.files, target);
  return validated.manifest;
}

export function sandboxImage() {
  return process.env.SKILL_SANDBOX_IMAGE || 'mssclaw-python:1';
}

const agentInputs = {
  extensions: ['.txt', '.md', '.csv', '.json', '.xlsx', '.pdf', '.docx', '.pptx', '.png', '.jpg', '.jpeg'],
  maxCount: 20,
};
const agentOutputs: SkillManifest['outputs'] = [
  { pattern: '*.md', mime: 'text/markdown' },
  { pattern: '*.txt', mime: 'text/plain' },
  { pattern: '*.json', mime: 'application/json' },
  { pattern: '*.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  { pattern: '*.png', mime: 'image/png' },
];

export function validateAgentPackage(data: Buffer) {
  const archive = unpackZip(data);
  for (const path of archive.keys()) {
    if (path.startsWith('__MACOSX/') || path.split('/').at(-1) === '.DS_Store') archive.delete(path);
  }
  const candidates = [...archive.keys()].filter(
    (path) => path === 'SKILL.md' || /^[^/]+\/SKILL\.md$/.test(path),
  );
  if (candidates.length !== 1) throw new Error('agent_skill_document_required');
  const entry = candidates[0];
  const prefix = entry.slice(0, -'SKILL.md'.length);
  const files = new Map<string, Buffer>();
  for (const [path, content] of archive) {
    if (!path.startsWith(prefix)) throw new Error('agent_package_multiple_roots');
    files.set(path.slice(prefix.length), content);
  }
  const bytes = files.get('SKILL.md')!;
  if (bytes.length > 32000) throw new Error('agent_skill_document_too_large');
  const instructions = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n/g, '\n');
  const match = /^---[ \t]*\n([\s\S]+?)\n---[ \t]*\n([\s\S]+)$/.exec(instructions);
  if (!match || !match[2].trim()) throw new Error('invalid_agent_skill_document');
  const metadata = z.object({
    name: z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    description: z.string().trim().min(1).max(1024),
  }).parse(parseYaml(match[1], { maxAliasCount: 0 }));
  return { name: metadata.name, instructions, files, manifest: { inputs: agentInputs, outputs: agentOutputs } };
}
