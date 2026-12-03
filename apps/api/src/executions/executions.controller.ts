/**
 * [INPUT]: 成员会话、执行服务和 Skill 运行队列。
 * [OUTPUT]: 提供运行流、模型探测、执行列表及内容评测。
 * [POS]: 按 Skill 模式分派已有对话和队列任务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SkillRunLauncher } from './skill-run-launcher';
import { SkillRunService, terminal } from '../skill-worker/skill-run.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ExecutionsService } from './executions.service';
import type {
  StreamExecutionDto,
  StreamExecutionRequest,
} from './dto/stream-execution.dto';
import { SseConcurrencyGuard } from '../common/sse-concurrency.guard';
import type { CatalogViewer } from '../persistence/persistence.service';
import { PlatformDocsService } from '../persistence/platform-docs.service';
// 单租户：原路由参数 workspaceId 固定为平台空间，方法体沿用这个名字（服务层还用它拼 center_record 的记录 id，对应文档迁到正式表时一起去掉）
import { PLATFORM_WORKSPACE_ID as workspaceId } from '../common/platform-workspace';

function sessionToken(authorization?: string, xSessionToken?: string): string | undefined {
  const raw = (authorization ?? '').trim();
  if (raw.toLowerCase().startsWith('bearer ')) return raw.slice(7).trim() || undefined;
  const alternate = (xSessionToken ?? '').trim();
  return alternate || undefined;
}

@Controller()
export class ExecutionsController {
  constructor(
    private readonly executionsService: ExecutionsService,
    private readonly docs: PlatformDocsService,
    private readonly prisma: PrismaService,
    private readonly launcher: SkillRunLauncher,
    private readonly skillRuns: SkillRunService,
  ) {}

  /**
   * 用与聊天完全相同的服务端 SSE 链路探测模型。候选配置只驻留本次请求，
   * 方便“添加模型”先调试再保存；不写入 llm-config，也不返回 Key/响应正文。
   */
  @Post('llm-config/test')
  async testLlmConfig(
    @Body() body: unknown,
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    await this.requireWorkspaceMember(workspaceId, authorization, xSessionToken);

    if (body != null && (typeof body !== 'object' || Array.isArray(body))) {
      throw new BadRequestException('llm_test_body_must_be_object');
    }
    const input = (body ?? {}) as Record<string, unknown>;

    const hasCandidateField =
      ['baseUrl', 'apiKey'].some((key) => Object.prototype.hasOwnProperty.call(input, key));
    if (hasCandidateField) {
      return this.executionsService.testLlmConnection(workspaceId, undefined, {
        model: input.model,
        baseUrl: input.baseUrl,
        apiKey: input.apiKey,
      });
    }

    const requestedModel = input.model;
    if (requestedModel !== undefined && typeof requestedModel !== 'string') {
      throw new BadRequestException('model_must_be_string');
    }
    return this.executionsService.testLlmConnection(workspaceId, requestedModel as string | undefined);
  }

  @Post('skills/evaluate')
  async evaluateSkill(
    @Body() body: unknown,
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    await this.requireWorkspaceMember(workspaceId, authorization, xSessionToken);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('skill_evaluation_body_must_be_object');
    }
    return this.executionsService.evaluateSkill(workspaceId, body as Record<string, unknown>);
  }

  @Post('skills/hub-tags')
  async tagSkillHub(
    @Body() body: unknown,
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    await this.requireWorkspaceMember(workspaceId, authorization, xSessionToken);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('skill_hub_tags_body_must_be_object');
    }
    return this.executionsService.tagSkillHub(workspaceId, body as Record<string, unknown>);
  }

  @Get('executions')
  async list(
    @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    const user = await this.requireWorkspaceMember(workspaceId, authorization, xSessionToken);
    const n = limit ? Number(limit) : 50;
    return this.executionsService.list(workspaceId, String(user.id), Number.isFinite(n) ? n : 50);
  }

  @Post('executions/stream')
  async stream(
    @Body() body: StreamExecutionDto,
    @Req() req: Request,
    @Res() res: Response,
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    const user = await this.requireWorkspaceMember(workspaceId, authorization, xSessionToken);
    if (!body?.chatId || typeof body.chatId !== 'string' || !body?.message || typeof body.message !== 'string') {
      res.status(400).json({ message: 'chatId and message are required' });
      return;
    }

    let fallback = false;
    if (body.assetType === 'skill' && body.assetId) {
      const skill = await this.prisma.skill.findUnique({ where: { id: body.assetId }, select: { executionMode: true } });
      if (skill) {
        if (!SseConcurrencyGuard.acquire()) throw new HttpException('Too many concurrent execution streams', HttpStatus.TOO_MANY_REQUESTS);
        try {
          // 模式、包、成员和版本均由入队服务解析。流式请求只可提供目标和文件。
          const result = await this.launcher.create({
            skillId: body.assetId,
            inputBlobIds: body.inputBlobIds,
            task: skill.executionMode === 'agent' ? body.message : undefined,
          }, user);
          if ('id' in result) {
            await this.streamRun(result.id, String(user.id), res);
            return;
          }
          fallback = result.fallback;
        } finally {
          SseConcurrencyGuard.release();
        }
      }
    }
    const userId = String(user.id);
    // Build a fresh object so a caller-supplied `userId` (even if added to a future
    // wire DTO) can never become trusted execution identity.
    const execution: StreamExecutionRequest = {
      chatId: body.chatId,
      message: body.message,
      workspaceId,
      model: typeof body.model === 'string' ? body.model.trim() : undefined,
      planSteps: body.planSteps,
      systemPrompt: body.systemPrompt,
      agentName: body.agentName,
      actionType: body.actionType,
      kbContext: body.kbContext,
      assetId: body.assetId,
      assetType: body.assetType,
      userId,
    };

    if (!SseConcurrencyGuard.acquire()) throw new HttpException('Too many concurrent execution streams', HttpStatus.TOO_MANY_REQUESTS);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    if (fallback) res.write(`data: ${JSON.stringify({ type: 'token', content: '脚本执行未启用，回退 prompt。\n' })}\n\n`);

    const abortController = new AbortController();
    const onClose = () => abortController.abort();
    req.on('close', onClose);

    try {
      for await (const event of this.executionsService.createStream(execution, abortController.signal)) {
        if (abortController.signal.aborted) break;
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown stream error';
      const detail = error instanceof Error ? error.stack ?? error.message : undefined;
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ type: 'error', message, detail })}\n\n`);
      }
    } finally {
      req.off('close', onClose);
      SseConcurrencyGuard.release();
      if (!res.writableEnded) res.end();
    }
  }

  private async streamRun(runId: string, memberId: string, res: Response) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    let seq = 0;
    try {
      while (!res.destroyed && !res.writableEnded) {
        const events = await this.skillRuns.events(runId, memberId, seq);
        for (const event of events) {
          res.write(`data: ${JSON.stringify(event)}\n\n`);
          seq = event.seq;
          const payload = event.payload as { status?: string };
          if (event.type === 'status' && payload.status && terminal(payload.status)) return;
        }
        if (events.length < 200) await new Promise(resolve => setTimeout(resolve, 1000));
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  }

  private async requireWorkspaceMember(
    workspaceId: string,
    authorization?: string,
    xSessionToken?: string,
  ): Promise<NonNullable<CatalogViewer>> {
    const session = await this.docs.me(sessionToken(authorization, xSessionToken), workspaceId);
    if (!session.ok) {
      throw new UnauthorizedException(session.error || 'platform_docs_login_required');
    }
    return session.user;
  }
}
