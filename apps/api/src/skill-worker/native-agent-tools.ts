/**
 * [INPUT]: 接收本次运行的附件、输出目录和取消信号。
 * [OUTPUT]: 提供附件列表、文本读取、文本交付与评论汇总工具。
 * [POS]: 原生 Agent 仅通过这些具名工具使用 Worker 资源。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { tool } from 'langchain';
import { z } from 'zod';
import { runNativeTableTool } from './native-table-task';
import { NATIVE_TEXT_MAX_BYTES as TEXT_LIMIT, NATIVE_TEXT_EXTENSIONS } from './package';

export interface NativeAgentWorkspace {
  instructions: string;
  inputs: ReadonlyMap<string, Buffer>;
  outputDir: string;
}

const inputName = z.string().min(1).max(512).describe('list_inputs 返回的完整附件名');

export function createNativeAgentTools(workspace: NativeAgentWorkspace, signal: AbortSignal) {
  const names = new Set<string>();
  function input(name: string) {
    signal.throwIfAborted();
    const file = workspace.inputs.get(name);
    if (!file) throw new Error('input_not_found');
    return file;
  }
  async function save<T>(name: string, prepare: () => Promise<{ bytes: Buffer; result: T }>) {
    signal.throwIfAborted();
    const key = name.normalize('NFC').toLowerCase();
    if (names.has(key)) throw new Error('artifact_name_in_use');
    names.add(key);
    try {
      const { bytes, result } = await prepare();
      if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('invalid_artifact_size');
      try {
        await writeFile(join(workspace.outputDir, name), bytes, { flag: 'wx', mode: 0o600, signal });
      } catch {
        signal.throwIfAborted();
        throw new Error('artifact_write_failed');
      }
      return result;
    } catch (error) {
      names.delete(key);
      throw error;
    }
  }

  return [
    tool(() => {
      signal.throwIfAborted();
      return JSON.stringify(Array.from(workspace.inputs, ([name, bytes]) => ({ name, size: bytes.length })));
    }, { name: 'list_inputs', description: '列出成员为本次运行上传的附件名称和字节数。', schema: z.object({}) }),
    tool(({ name }) => {
      const bytes = input(name);
      if (!NATIVE_TEXT_EXTENSIONS.has(extname(name).toLowerCase())) throw new Error('input_text_type_not_supported');
      if (bytes.length > TEXT_LIMIT) throw new Error('input_text_too_large');
      if (bytes.includes(0)) throw new Error('input_invalid_text');
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }, { name: 'read_input', description: '读取最多 48000 字节的 UTF-8 TXT、Markdown、CSV 或 JSON 附件。', schema: z.object({ name: inputName }) }),
    tool(async ({ name, content }) => {
      // 只接受跨平台的单个文件名，排除 Windows 设备名与卷名。
      const stem = name.split('.')[0].trimEnd();
      if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]*\.(?:md|txt|json)$/u.test(name)
          || /^(?:con|prn|aux|nul|(?:com|lpt)[0-9¹²³])$/i.test(stem)) throw new Error('invalid_artifact_name');
      if (Buffer.byteLength(content) > TEXT_LIMIT || content.includes('\0')) throw new Error('invalid_artifact_text');
      if (name.endsWith('.json')) JSON.parse(content);
      return save(name, async () => ({ bytes: Buffer.from(content), result: name }));
    }, { name: 'write_text_artifact', description: '交付 UTF-8 文本文件。填写唯一文件名，支持 .md、.txt、.json，最多 48000 字节。', schema: z.object({ name: z.string().min(1).max(120), content: z.string().min(1).max(TEXT_LIMIT) }) }),
    tool(async ({ name }) => {
      const bytes = input(name);
      if (extname(name).toLowerCase() !== '.csv') throw new Error('reviews_csv_required');
      const artifact = 'review-summary.xlsx';
      const summary = await save(artifact, async () => {
        const report = await runNativeTableTool('summarize_reviews', bytes, signal);
        return { bytes: report.workbook, result: report.summary };
      });
      let length = 0;
      const rows: object[] = [];
      for (const row of summary) {
        length += Buffer.byteLength(JSON.stringify(row)) + 1;
        if (length > TEXT_LIMIT) break;
        rows.push(row);
      }
      return JSON.stringify({ artifact, sites: summary.length, summary: rows, truncated: rows.length !== summary.length });
    }, { name: 'summarize_reviews', description: '读取指定 CSV 的 site、rating 列，按站点统计评论数、均星及差评率，同时交付 review-summary.xlsx。', schema: z.object({ name: inputName }) }),
  ];
}
