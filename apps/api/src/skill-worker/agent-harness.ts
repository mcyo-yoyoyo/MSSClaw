/**
 * [INPUT]: 使用固定版本的 Skill、成员任务、模型配置和独占容器会话。
 * [OUTPUT]: 执行有步数上限的工具循环，返回最终正文并记录工具事件。
 * [POS]: Worker 通过 Deep Agents 的 Skills 和文件工具连接模型与沙箱。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { ChatOpenAI } from '@langchain/openai';
import {
  BaseSandbox, createFilesystemMiddleware, createSkillsMiddleware,
  type FileDownloadResponse, type FileUploadResponse,
} from 'deepagents';
import { createAgent, createMiddleware } from 'langchain';
import type { NestLlmRuntimeConfig } from '../executions/llm.client';
import type { SandboxSession } from './sandbox-driver';

const TOOL_LABELS: Record<string, string> = {
  ls: '列出文件', read_file: '读取文件', write_file: '写入文件',
  glob: '查找文件', grep: '查找正文', execute: '运行沙箱命令',
};
type ToolEvent = (type: 'step_start' | 'step_end', data: { name: string; label: string }) => Promise<unknown>;

class RunBackend extends BaseSandbox {
  constructor(readonly id: string, private readonly session: SandboxSession) { super(); }

  async execute(command: string) {
    if (Buffer.byteLength(command) > 64 * 1024) throw new Error('agent_command_too_large');
    const result = await this.session.execute(['sh', '-c', command]);
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
    return { exitCode: result.exitCode, output, truncated: Buffer.byteLength(output) >= 65536 };
  }

  async downloadFiles(paths: string[]): Promise<FileDownloadResponse[]> {
    const responses: FileDownloadResponse[] = [];
    for (const path of paths) {
      const result = await this.session.execute([
        'python3', '-I', '-S', '-c',
        'import base64,sys; b=open(sys.argv[1],"rb").read(48001); sys.exit(2) if len(b)>48000 else print(base64.b64encode(b).decode())',
        path,
      ]);
      responses.push(result.exitCode === 0
        ? { path, content: Buffer.from(result.stdout.trim(), 'base64'), error: null }
        : { path, content: null, error: 'invalid_path' });
    }
    return responses;
  }

  async uploadFiles(files: Array<[string, Uint8Array]>): Promise<FileUploadResponse[]> {
    const responses: FileUploadResponse[] = [];
    for (const [path, bytes] of files) {
      if (bytes.length > 48000) {
        responses.push({ path, error: 'invalid_path' });
        continue;
      }
      const result = await this.session.execute([
        'python3', '-I', '-S', '-c',
        'import base64,pathlib,sys; p=pathlib.Path(sys.argv[1]); p.parent.mkdir(parents=True,exist_ok=True); p.write_bytes(base64.b64decode(sys.argv[2]))',
        path, Buffer.from(bytes).toString('base64'),
      ]);
      responses.push({ path, error: result.exitCode === 0 ? null : 'permission_denied' });
    }
    return responses;
  }
}

export async function runAgentSkill(params: {
  runId: string; name: string; task: string; session: SandboxSession;
  model: NestLlmRuntimeConfig; signal: AbortSignal; onToolEvent: ToolEvent;
}) {
  const { model, signal, name } = params;
  const backend = new RunBackend(params.runId, params.session);
  let modelCalls = 0;
  let toolCalls = 0;
  let limitHit = false;
  const budget = createMiddleware({
    name: 'SkillRunBudget',
    wrapModelCall: async (request, next) => {
      signal.throwIfAborted();
      if (modelCalls === 0 && !request.messages.some((message) => {
        const skill = message.additional_kwargs?.skill;
        return skill && typeof skill === 'object' && 'name' in skill && skill.name === name;
      })) throw new Error('agent_skill_not_loaded');
      if (++modelCalls > 8 || limitHit) throw new Error('agent_step_limit');
      return next(request);
    },
    wrapToolCall: async (request, next) => {
      signal.throwIfAborted();
      if (++toolCalls > 24) {
        limitHit = true;
        throw new Error('agent_step_limit');
      }
      const tool = request.toolCall.name;
      const event = { name: tool, label: TOOL_LABELS[tool] || tool };
      await params.onToolEvent('step_start', event);
      const result = await next(request);
      await params.onToolEvent('step_end', event);
      return result;
    },
  });

  // 仅装配文件和 Skill 中间件，所有工具共用本次容器及调用预算。
  const agent = createAgent({
    model: new ChatOpenAI({
      model: model.model, apiKey: model.apiKey, maxRetries: 0, timeout: 60000,
      maxTokens: model.maxTokens, useResponsesApi: false,
      configuration: { baseURL: model.baseUrl },
    }),
    systemPrompt: '你正在 MSSClaw 中运行用户选定的 Skill。遵循此 Skill，按需实际调用工具。输入位于 /input，脚本和参考材料位于选定的 Skill 目录。将最终交付文件放在 /output 根目录，仅支持 md、txt、json、xlsx 和 png。临时文件放 /tmp。无法完成时说明原因。',
    middleware: [
      createFilesystemMiddleware({ backend, tools: ['ls', 'read_file', 'write_file', 'glob', 'grep', 'execute'] }),
      createSkillsMiddleware({ backend, sources: ['/skill/'] }),
      budget,
    ],
  });
  try {
    const result = await agent.invoke({
      messages: [{ role: 'user', content: params.task }], pinnedSkills: [name],
    }, { signal, recursionLimit: 80 });
    const last = result.messages.at(-1);
    if (limitHit) throw new Error('agent_step_limit');
    if (!last || last.type !== 'ai' || !last.text.trim()) throw new Error('agent_empty_answer');
    if (last.text.length > 64000) throw new Error('agent_answer_too_large');
    return last.text;
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (limitHit || (error instanceof Error && error.message.includes('agent_step_limit'))) throw new Error('agent_step_limit');
    if (error instanceof Error && ['agent_empty_answer', 'agent_answer_too_large', 'agent_skill_not_loaded'].includes(error.message)) throw error;
    const status = error && typeof error === 'object' && 'status' in error ? error.status : null;
    if (status === 401 || status === 403) throw new Error('agent_model_auth_failed');
    if (status === 429) throw new Error('agent_model_rate_limited');
    // 网关错误可含上游响应和凭据，运行记录只写稳定错误码。
    throw new Error('agent_model_or_tool_failed');
  }
}
