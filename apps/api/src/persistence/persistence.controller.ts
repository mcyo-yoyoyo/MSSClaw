/**
 * [INPUT]: 集市持久层、成员会话和 BlobStoreService。
 * [OUTPUT]: 提供运营、集市及通用文件读写接口。
 * [POS]: 通用下载拒绝运行私有对象。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  Headers,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Param,
  PayloadTooLargeException,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { pipeline } from 'stream';
import {
  PersistenceService,
  MARKET_ENGAGEMENT_EVENT_ACTIONS,
  type MarketEngagementEventAction,
  type MarketplacePayload,
  type PortalContentPayload,
} from './persistence.service';
import { BlobStoreService, packageArchiveMimeType } from './blob-store.service';
import { hasValidApiKey } from '../common/optional-api-key.guard';
import { operationActorFrom } from './operation-log';
import { PlatformDocsService } from './platform-docs.service';
// 单租户：原路由参数 workspaceId 固定为平台空间，方法体沿用这个名字（服务层还用它拼 center_record 的记录 id，对应文档迁到正式表时一起去掉）
import { PLATFORM_WORKSPACE_ID as workspaceId } from '../common/platform-workspace';

const MARKET_ENGAGEMENT_ACTIONS = new Set([
  'detail',
  'detail_direct',
  'share',
  'view',
  'use',
  'redirect',
  'download',
  'favorite',
  'unfavorite',
  'like',
  'unlike',
  'dislike',
  'undislike',
  'favorite_cancel',
  'like_cancel',
  'dislike_cancel',
  'call',
]);

/** 纯计数动作：游客浏览也应计入，无个人态写入 */
const ANONYMOUS_MARKET_ENGAGEMENT_ACTIONS = new Set([
  'detail',
  'detail_direct',
  'view',
  'use',
  'redirect',
]);
const MARKET_ENGAGEMENT_EVENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const GUEST_VISITOR_ID_RE =
  /^guest:([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const MARKET_CONTENT_ID_CONTROL_RE = /[\u0000-\u001f\u007f]/;

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function sessionToken(authorization?: string, xSessionToken?: string): string | undefined {
  const raw = (authorization ?? '').trim();
  if (raw.toLowerCase().startsWith('bearer ')) return raw.slice(7).trim() || undefined;
  return (xSessionToken ?? '').trim() || undefined;
}

const UNSAFE_INLINE_MIME_TYPES = new Set([
  'application/ecmascript',
  'application/javascript',
  'application/xhtml+xml',
  'application/xml',
  'image/svg+xml',
  'text/ecmascript',
  'text/html',
  'text/javascript',
  'text/xml',
]);

const PUBLIC_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);

function isUnsafeInlineMimeType(value: string): boolean {
  const mimeType = value.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return UNSAFE_INLINE_MIME_TYPES.has(mimeType);
}

@Controller()
export class PersistenceController {
  private readonly logger = new Logger(PersistenceController.name);

  constructor(
    private readonly persistence: PersistenceService,
    private readonly blobs: BlobStoreService,
    private readonly docs: PlatformDocsService,
  ) {}

  /** 会话按登录人读写：个人任务只见自己的，WarRoom 只见自己在成员里的 */
  @Get('sessions')
  async getSessions(
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    return this.persistence.getSessions(await this.requireSessionUserId(authorization, xSessionToken));
  }

  @Put('sessions')
  async putSessions(
    @Body() body: { chats?: unknown },
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    return this.persistence.putSessions(await this.requireSessionUserId(authorization, xSessionToken), body?.chats ?? {});
  }

  @Get('inbox/messages')
  getInboxMessages(
    @Query('userId') userId: string,
  ) {
    if (!userId) throw new BadRequestException('userId_required');
    return this.persistence.getInboxMessages(workspaceId, userId);
  }

  @Post('inbox/messages')
  createInboxMessage(
    @Body()
    body: {
      id?: string;
      kind?: string;
      title?: string;
      body?: string;
      fromUserId?: string;
      fromName?: string;
      toUserId?: string;
      createdAt?: string;
      meta?: Record<string, unknown>;
    },
  ) {
    if (!body.id || !body.title || !body.body || !body.toUserId) {
      throw new BadRequestException('id_title_body_toUserId_required');
    }
    return this.persistence.createInboxMessage(workspaceId, {
      id: body.id,
      kind: body.kind || 'system',
      title: body.title,
      body: body.body,
      fromUserId: body.fromUserId,
      fromName: body.fromName || '系统',
      toUserId: body.toUserId,
      createdAt: body.createdAt,
      meta: body.meta,
    });
  }

  @Post('inbox/messages/:messageId/read')
  markInboxMessageRead(
    @Param('messageId') messageId: string,
    @Body() body: { userId?: string },
  ) {
    if (!body.userId) throw new BadRequestException('userId_required');
    return this.persistence.markInboxMessageRead(workspaceId, body.userId, messageId);
  }

  @Post('inbox/read-all')
  markAllInboxMessagesRead(
    @Body() body: { userId?: string },
  ) {
    if (!body.userId) throw new BadRequestException('userId_required');
    return this.persistence.markAllInboxMessagesRead(workspaceId, body.userId);
  }

  @Delete('inbox/messages/:messageId')
  deleteInboxMessage(
    @Param('messageId') messageId: string,
    @Query('userId') userId: string,
  ) {
    if (!userId) throw new BadRequestException('userId_required');
    return this.persistence.deleteInboxMessageForUser(workspaceId, userId, messageId);
  }

  @Get('marketplace')
  getMarketplace() {
    return this.persistence.getMarketplace(workspaceId);
  }

  @Put('marketplace')
  async putMarketplace(
    @Body() body: MarketplacePayload,
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    return this.persistence.putMarketplace(workspaceId, body, await optionalActor(this.docs, authorization, xSessionToken));
  }

  /**
   * 游客可读聚合计数；个人态（votes / favorites）仅在有效会话下返回。
   * userId 一律由会话解析，不再信任调用方传参。
   */
  @Get('market-engagement')
  async getMarketEngagement(
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    const userId = await this.optionalSessionUserId(workspaceId, authorization, xSessionToken);
    return this.persistence.getMarketEngagement(workspaceId, userId);
  }

  /**
   * detail / view / use 允许游客计数；download / favorite / like / dislike 必须登录，
   * 且 userId 只从会话解析，防止伪造他人身份写互动。
  */
  @Post('market-engagement/:contentId/actions')
  // 匿名流量先按 IP 收口；服务内再按访客静默限流并设置数据库每日上限。
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  async mutateMarketEngagement(
    @Param('contentId') contentId: string,
    @Body()
    body: {
      action?: MarketEngagementEventAction;
      active?: boolean;
      eventId?: string;
      visitorId?: string;
      assetType?: 'tool' | 'skill' | 'agent' | 'office-scene' | 'case' | 'unknown';
      success?: boolean;
      durationMs?: number;
      inputTokens?: number;
      outputTokens?: number;
      errorCode?: string;
      shareCode?: string;
    },
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    if (!body?.action || !MARKET_ENGAGEMENT_ACTIONS.has(body.action)) {
      throw new BadRequestException('invalid_market_engagement_action');
    }
    const normalizedContentId = contentId.trim();
    if (
      !normalizedContentId ||
      normalizedContentId.length > 200 ||
      MARKET_CONTENT_ID_CONTROL_RE.test(normalizedContentId)
    ) {
      throw new BadRequestException('invalid_market_engagement_content_id');
    }
    const eventId = trimmedString(body.eventId);
    if (!MARKET_ENGAGEMENT_EVENT_ID_RE.test(eventId)) {
      throw new BadRequestException('invalid_market_engagement_event_id');
    }
    const action = body.action;
    const userId = await this.optionalSessionUserId(workspaceId, authorization, xSessionToken);
    if (!userId && !ANONYMOUS_MARKET_ENGAGEMENT_ACTIONS.has(action)) {
      throw new UnauthorizedException('market_engagement_login_required');
    }
    const guestVisitorId = userId ? undefined : this.requireGuestVisitorId(body.visitorId);
    return this.persistence.mutateMarketEngagement(workspaceId, normalizedContentId, {
      action: action as MarketEngagementEventAction,
      userId,
      active: body.active,
      eventId,
      visitorId: guestVisitorId,
      assetType: body.assetType,
      success: body.success,
      durationMs: body.durationMs,
      inputTokens: body.inputTokens,
      outputTokens: body.outputTokens,
      errorCode: body.errorCode,
      shareCode: body.shareCode,
    });
  }

  /** 详情页打开时取好分享编号，点分享时才能在用户手势内同步复制链接。分享必须登录。 */
  @Post('market-engagement/:contentId/share-code')
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  async getMarketShareCode(
    @Param('contentId') contentId: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    const normalizedContentId = contentId.trim();
    if (
      !normalizedContentId ||
      normalizedContentId.length > 200 ||
      MARKET_CONTENT_ID_CONTROL_RE.test(normalizedContentId)
    ) {
      throw new BadRequestException('invalid_market_engagement_content_id');
    }
    const userId = await this.optionalSessionUserId(workspaceId, authorization, xSessionToken);
    if (!userId) throw new UnauthorizedException('market_engagement_login_required');
    return this.persistence.getMarketShareCode(workspaceId, normalizedContentId, userId);
  }

  /**
   * 通用市场埋点入口。页面曝光、详情进入和互动统一走同一套会话/游客
   * 身份校验、幂等键和限流；不让调用方传入任意 userId。
   */
  @Post('market-engagement/events')
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  async recordMarketEngagementEvent(
    @Body()
    body: {
      contentId?: string;
      action?: MarketEngagementEventAction;
      active?: boolean;
      eventId?: string;
      visitorId?: string;
      assetType?: 'tool' | 'skill' | 'agent' | 'office-scene' | 'case' | 'unknown';
      success?: boolean;
      durationMs?: number;
      inputTokens?: number;
      outputTokens?: number;
      errorCode?: string;
      shareCode?: string;
    },
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    const normalizedContentId = String(body?.contentId ?? '').trim();
    if (
      !normalizedContentId ||
      normalizedContentId.length > 200 ||
      MARKET_CONTENT_ID_CONTROL_RE.test(normalizedContentId)
    ) {
      throw new BadRequestException('invalid_market_engagement_content_id');
    }
    const action = String(body?.action ?? '').trim().toLowerCase();
    if (!MARKET_ENGAGEMENT_ACTIONS.has(action) || !MARKET_ENGAGEMENT_EVENT_ACTIONS.has(action as MarketEngagementEventAction)) {
      throw new BadRequestException('invalid_market_engagement_action');
    }
    const eventId = trimmedString(body?.eventId);
    if (!MARKET_ENGAGEMENT_EVENT_ID_RE.test(eventId)) {
      throw new BadRequestException('invalid_market_engagement_event_id');
    }
    const userId = await this.optionalSessionUserId(workspaceId, authorization, xSessionToken);
    if (!userId && !ANONYMOUS_MARKET_ENGAGEMENT_ACTIONS.has(action)) {
      throw new UnauthorizedException('market_engagement_login_required');
    }
    const guestVisitorId = userId ? undefined : this.requireGuestVisitorId(body?.visitorId);
    return this.persistence.mutateMarketEngagement(workspaceId, normalizedContentId, {
      action: action as MarketEngagementEventAction,
      userId,
      active: body?.active,
      eventId,
      visitorId: guestVisitorId,
      assetType: body?.assetType,
      success: body?.success,
      durationMs: body?.durationMs,
      inputTokens: body?.inputTokens,
      outputTokens: body?.outputTokens,
      errorCode: body?.errorCode,
      shareCode: body?.shareCode,
    });
  }

  /** 有会话返回 userId，游客返回空串；不抛错，供游客只读路径复用 */
  private async optionalSessionUserId(
    workspaceId: string,
    authorization?: string,
    xSessionToken?: string,
  ): Promise<string> {
    const token = sessionToken(authorization, xSessionToken);
    if (!token) return '';
    const session = await this.docs.me(token, workspaceId);
    if (!session.ok) return '';
    return String(session.user?.id ?? '').trim();
  }

  private async requireSessionUserId(authorization?: string, xSessionToken?: string): Promise<string> {
    const userId = await this.optionalSessionUserId(workspaceId, authorization, xSessionToken);
    if (!userId) throw new UnauthorizedException('login_required');
    return userId;
  }

  private requireGuestVisitorId(raw?: unknown): string {
    const match = GUEST_VISITOR_ID_RE.exec(trimmedString(raw));
    if (!match?.[1]) throw new BadRequestException('invalid_guest_visitor_id');
    return match[1].toLowerCase();
  }

  @Get('portal-content')
  getPortalContent() {
    return this.persistence.getPortalContent(workspaceId);
  }

  @Put('portal-content')
  putPortalContent(
    @Body() body: PortalContentPayload,
  ) {
    return this.persistence.putPortalContent(workspaceId, body ?? { items: [] });
  }

  @Post('portal-content/items')
  createPortalContentItem(@Body() body: unknown) {
    return this.persistence.savePortalContentItem(body);
  }

  @Put('portal-content/items/:id')
  updatePortalContentItem(@Param('id') id: string, @Body() body: unknown) {
    const record = body && typeof body === 'object' && !Array.isArray(body) ? { ...body, id } : { id };
    return this.persistence.savePortalContentItem(record);
  }

  @Delete('portal-content/items/:id')
  deletePortalContentItem(@Param('id') id: string) {
    return this.persistence.savePortalContentItem(undefined, id);
  }

  /** 对象存储 blob：用 base64 JSON 上传，避免额外 multer 依赖 */
  @Post('blobs')
  async putBlob(
    @Body()
    body: { name?: string; mimeType?: string; dataBase64?: string },
  ) {
    if (!body?.dataBase64 || !body?.name) {
      throw new BadRequestException('name_and_dataBase64_required');
    }
    try {
      return await this.blobs.putBase64({
        name: body.name,
        mimeType: body.mimeType,
        dataBase64: body.dataBase64,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'blob_failed';
      throw new BadRequestException(msg);
    }
  }

  /** 用户侧 Skill / Agent 原包：流式写入对象存储，保留配置的体积上限。 */
  @Post('blobs/packages')
  async putPackageBlob(
    @Req() req: Request,
  ) {
    return this.storePackageBlob(req);
  }

  /** 运营后台 Skill 原包：仅平台运营/能力开发可用，不设应用层体积上限。 */
  @Post('blobs/packages/ops')
  async putOpsPackageBlob(
    @Req() req: Request,
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    const session = await this.docs.me(
      sessionToken(authorization, xSessionToken),
      workspaceId,
    );
    if (!session.ok) {
      throw new UnauthorizedException(session.error || 'package_upload_login_required');
    }
    const role = String(session.user?.platformRole ?? '');
    if (role !== 'super_admin' && role !== 'capability_ops') {
      throw new ForbiddenException('package_upload_ops_required');
    }
    return this.storePackageBlob(req, null);
  }

  private async storePackageBlob(
    req: Request,
    maxBytes?: number | null,
  ) {
    const encodedName = req.header('x-file-name')?.trim();
    if (!encodedName) throw new BadRequestException('x_file_name_required');

    let name: string;
    try {
      name = decodeURIComponent(encodedName);
    } catch {
      throw new BadRequestException('invalid_x_file_name');
    }
    if (!name.trim()) throw new BadRequestException('x_file_name_required');

    const contentLengthHeader = req.header('content-length');
    let contentLength: number | undefined;
    if (contentLengthHeader !== undefined) {
      if (!/^\d+$/.test(contentLengthHeader)) {
        throw new BadRequestException('invalid_content_length');
      }
      contentLength = Number(contentLengthHeader);
      if (!Number.isSafeInteger(contentLength)) {
        throw new BadRequestException('invalid_content_length');
      }
    }

    try {
      return await this.blobs.putPackageStream({
        name,
        stream: req,
        contentLength,
        maxBytes,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'package_blob_failed';
      if (msg.startsWith('package_blob_too_large:')) {
        throw new PayloadTooLargeException(msg);
      }
      if (msg === 'empty_blob' || msg === 'unsupported_package_type') {
        throw new BadRequestException(msg);
      }
      this.logger.error(
        'Package blob upload failed',
        err instanceof Error ? err.stack : String(err),
      );
      throw new InternalServerErrorException('package_blob_failed');
    }
  }

  @Delete('blobs/:blobId')
  async deleteBlob(
    @Param('blobId') blobId: string,
    @Req() req: Request,
  ) {
    try {
      await this.blobs.delete(blobId, req.header('x-blob-delete-token')?.trim());
      return { ok: true, id: blobId };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'blob_delete_failed';
      if (msg === 'invalid_blob_id') throw new BadRequestException(msg);
      if (msg === 'blob_not_found' || msg === 'blob_delete_denied') {
        throw new NotFoundException('blob_not_found');
      }
      this.logger.error(
        'Blob deletion failed',
        err instanceof Error ? err.stack : String(err),
      );
      throw new InternalServerErrorException('blob_delete_failed');
    }
  }

  /** 去租户前存下的文件地址（库里、聊天记录、邮件）：永久跳到新地址。 */
  @Get('workspaces/:legacyWorkspaceId/blobs/:blobId')
  legacyBlobRedirect(@Param('blobId') blobId: string, @Res() res: Response) {
    if (!/^[0-9a-f]{32}$/.test(blobId)) throw new NotFoundException('blob_not_found');
    res.redirect(301, `/api/v1/blobs/${blobId}`);
  }

  @Get('blobs/:blobId')
  @Header('Cache-Control', 'private, max-age=3600')
  async getBlob(
    @Param('blobId') blobId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const { meta, size, stream } = await this.blobs.get(blobId);
    if (meta.privateOwner) { stream.destroy(); throw new NotFoundException('blob_not_found'); }
    const storedMimeType = meta.mimeType || 'application/octet-stream';
    // 守卫对本路由放行：栅格图片凭不可猜的随机 ID 公开读取（供 <img> 使用），其余类型仍要 API Key。
    if (!PUBLIC_IMAGE_MIME_TYPES.has(storedMimeType.split(';', 1)[0].trim().toLowerCase()) && !hasValidApiKey(req)) {
      stream.destroy();
      throw new UnauthorizedException('Invalid or missing X-API-Key');
    }
    const archiveMimeType = packageArchiveMimeType(meta.name);
    const unsafeInline = isUnsafeInlineMimeType(storedMimeType);
    const forceDownload = Boolean(archiveMimeType) || unsafeInline;
    res.setHeader(
      'Content-Type',
      archiveMimeType || (unsafeInline ? 'application/octet-stream' : storedMimeType),
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `${forceDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
    );
    res.setHeader('Content-Length', String(size));
    // 客户端中途断开时 pipeline 会销毁对象存储响应流，归还 S3 连接池里的连接。
    pipeline(stream, res, () => undefined);
  }
}

/** 部署级工具目录：所有 workspace 读取同一份快照。 */
@Controller('tools')
export class GlobalToolsController {
  constructor(
    private readonly persistence: PersistenceService,
    private readonly docs: PlatformDocsService,
  ) {}

  @Get()
  getTools() {
    return this.persistence.getGlobalTools();
  }

  @Put()
  async putTools(
    @Body() body: unknown,
    @Headers('authorization') authorization?: string,
    @Headers('x-session-token') xSessionToken?: string,
  ) {
    return this.persistence.putGlobalTools(body, await optionalActor(this.docs, authorization, xSessionToken));
  }
}

/** 带了有效登录就记下是谁；没带或令牌无效仍允许写入，操作人记为未登录 */
async function optionalActor(docs: PlatformDocsService, authorization?: string, xSessionToken?: string) {
  const token = sessionToken(authorization, xSessionToken);
  if (!token) return operationActorFrom(null);
  const session = await docs.me(token);
  return operationActorFrom(session.ok ? session.user : null);
}
