/**
 * [INPUT]: Skill 版本指定执行模式，部署环境控制开关。
 * [OUTPUT]: executionRoute 选择文本、脚本或 Agent 路径。
 * [POS]: 运行入口在入队前执行同一套模式校验。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { BadRequestException } from '@nestjs/common';

export type ExecutionMode = 'prompt' | 'script' | 'agent';

export function executionRoute(mode: unknown = 'prompt'): { mode: ExecutionMode; fallback: boolean } {
  if (mode !== 'prompt' && mode !== 'script' && mode !== 'agent') {
    throw new BadRequestException('invalid_execution_mode');
  }
  if (mode === 'agent' && process.env.SKILL_AGENT_EXECUTION_ENABLED !== 'true') {
    throw new BadRequestException('agent_execution_disabled');
  }
  const fallback = mode === 'script' && process.env.SKILL_SCRIPT_EXECUTION_ENABLED !== 'true';
  return { mode: fallback ? 'prompt' : mode, fallback };
}
