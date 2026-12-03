/**
 * [INPUT]: 读取工作区模型目录及部署环境配置。
 * [OUTPUT]: 为执行服务和 Skill Worker 解析同一模型与凭证。
 * [POS]: 仅在工作区未保存凭证且未指定模型时使用部署配置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { PrismaService } from '../prisma/prisma.service';
import { readLlmConfigDoc } from '../persistence/llm-config-store';
import { nestLlmConfigFromDoc, nestLlmConfigFromEnv } from './llm.client';

function hasCredential(value: unknown): boolean {
  if (!value || typeof value !== 'object' || !('apiKey' in value)) return false;
  return typeof value.apiKey === 'string' && Boolean(value.apiKey.trim());
}

export async function resolveWorkspaceModel(prisma: PrismaService, requestedModel?: string) {
  const doc = await readLlmConfigDoc(prisma);
  const model = nestLlmConfigFromDoc(doc, requestedModel);
  if (model) return model;

  const hasStoredKey = [doc?.platformModels, doc?.customModels].some(
    (entries) => Array.isArray(entries) && entries.some(hasCredential),
  );
  if (requestedModel?.trim() || hasCredential(doc) || hasStoredKey) return null;
  return nestLlmConfigFromEnv();
}
