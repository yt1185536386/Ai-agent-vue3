import { All, Controller, Logger, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response as ExpressResponse } from 'express';
import { RequirePerm } from '../auth/permissions.decorator';
import { UpstreamClient } from '../common/upstream-client';
import { PERM_AUTH } from '../users/permission-codes';
import { proxyForward } from './proxy-forward';

/**
 * 管理端统一入口(ai-service 侧):把 Prompt 工程(/v1/pe/**)与
 * Context 工程(/v1/cx/**)代理到 ai-service,管理端前端不再直连 26010。
 * 认证:透传 Authorization(ai-service require_perm 做 JWT 验签 + 权限码),
 * 并注入可信身份头覆盖前端自报值(X-User-Id 取自已验证的 JWT 载荷)。
 * 受全局 JwtAuthGuard + PermissionGuard 保护(见 app.module)。
 */
@Controller()
@RequirePerm(PERM_AUTH)
export class AiServiceProxyController {
  private readonly logger = new Logger(AiServiceProxyController.name);

  constructor(
    private readonly config: ConfigService,
    private readonly upstream: UpstreamClient,
  ) {}

  @All('v1/pe/{*splat}')
  @All('v1/cx/{*splat}')
  proxy(@Req() req: Request, @Res() res: ExpressResponse): Promise<void> {
    const user = req.user as { userId: string; username: string };
    const serviceKey = this.config.get<string>('NESTJS_SERVICE_KEY');
    return proxyForward(req, res, this.logger, {
      baseUrl:
        this.config.get<string>('AI_SERVICE_URL') ?? 'http://localhost:26010',
      unreachableLabel: 'AI 服务连接失败',
      client: this.upstream,
      extraHeaders: {
        ...(serviceKey ? { 'X-Service-Key': serviceKey } : {}),
        'X-User-Id': user.userId,
        // 用户名经 URL 编码透传(中文无法直接放 HTTP 头)
        'X-Username': encodeURIComponent(user.username ?? ''),
      },
    });
  }
}
