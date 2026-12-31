import { All, Controller, Logger, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response as ExpressResponse } from 'express';
import { RequirePerm } from '../auth/permissions.decorator';
import { UpstreamClient } from '../common/upstream-client';
import { PERM_AUTH } from '../users/permission-codes';
import { proxyForward } from './proxy-forward';

/**
 * 管理端统一入口(模型网关侧):把 /api/** 代理到 Java model-gateway 的管理接口
 * (渠道/策略/告警/统计/调用日志/模型调试),管理端前端不再直连 26015,
 * 生产环境只需暴露 NestJS 一个端口。
 * 认证语义不变:透传 Authorization,model-gateway 的 AuthInterceptor 自行验签
 * 并经 NestAuthClient 校验 @RequirePermission 权限码,细粒度权限仍由网关强制。
 * 受全局 JwtAuthGuard + PermissionGuard 保护(见 app.module)。
 */
@Controller('api')
@RequirePerm(PERM_AUTH)
export class AdminGatewayProxyController {
  private readonly logger = new Logger(AdminGatewayProxyController.name);

  constructor(
    private readonly config: ConfigService,
    private readonly upstream: UpstreamClient,
  ) {}

  @All('{*splat}')
  proxy(@Req() req: Request, @Res() res: ExpressResponse): Promise<void> {
    return proxyForward(req, res, this.logger, {
      baseUrl:
        this.config.get<string>('MODEL_GATEWAY_URL') ?? 'http://localhost:26015',
      unreachableLabel: '模型网关连接失败',
      client: this.upstream,
    });
  }
}
