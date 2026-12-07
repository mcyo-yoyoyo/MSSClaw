/**
 * [INPUT]: BlobStoreService 提供对象元数据和内容流。
 * [OUTPUT]: 限量读取文件。返回已校验的输入约束和原生工具名。
 * [POS]: Skill 入库、入队和 Worker 读取同一份包格式。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { BadRequestException } from '@nestjs/common';
import { MAX_PACKAGE_BYTES, validateAgentPackage, validatePackage } from '../skill-worker/package';
import { BlobStoreService } from './blob-store.service';

export async function blobBytes(blobs: BlobStoreService, id: string) {
  const blob = await blobs.get(id);
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    if (blob.meta.size > MAX_PACKAGE_BYTES) throw new Error('blob_too_large');
    for await (const chunk of blob.stream) {
      size += chunk.length;
      if (size > MAX_PACKAGE_BYTES) throw new Error('blob_too_large');
      chunks.push(Buffer.from(chunk));
    }
    return { bytes: Buffer.concat(chunks), meta: blob.meta };
  } finally {
    blob.stream.destroy();
  }
}

export async function readSkillPackage(blobs: BlobStoreService, mode: 'script' | 'agent', reference: unknown) {
  const id = (reference as { id?: unknown } | null)?.id;
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) throw new BadRequestException(`${mode}_package_required`);
  const { bytes, meta } = await blobBytes(blobs, id);
  try {
    // 运行输入和产物不得登记为共享的可执行包。
    if (meta.privateOwner) throw new Error('private_blob');
    if (mode === 'agent') return { id, inputs: validateAgentPackage(bytes).manifest.inputs };
    const { manifest } = validatePackage(bytes);
    return { id, inputs: manifest.inputs, nativeTool: manifest.nativeTool };
  } catch {
    throw new BadRequestException(`invalid_${mode}_package`);
  }
}
