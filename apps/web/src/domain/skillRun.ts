/**
 * [INPUT]: 读取运行接口的状态、事件和产物引用。
 * [OUTPUT]: 提供运行记录与事件的校验和类型。
 * [POS]: 约束运行面板从服务端展示的数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { z } from 'zod';

export const SkillRunSchema = z.object({
  id: z.string(),
  skillId: z.string(),
  skillVersion: z.string(),
  executionMode: z.enum(['script', 'agent']),
  task: z.string().nullish(),
  answer: z.string().nullish(),
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'timeout']),
  error: z.string().nullish(),
  artifacts: z.array(z.object({ id: z.string(), name: z.string(), mimeType: z.string(), size: z.number() })),
});
export type SkillRun = z.infer<typeof SkillRunSchema>;

export const SkillRunEventSchema = z.object({
  seq: z.number(),
  type: z.string(),
  payload: z.record(z.unknown()),
});
export type SkillRunEvent = z.infer<typeof SkillRunEventSchema>;
