import {
  BadRequestException,
  Controller,
  Get,
  Headers,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Public } from '../auth/public.decorator';
import { matchInternalService } from '../auth/internal-keys';
import { UsersService } from './users.service';

/**
 * 内部鉴权上下文接口(服务间调用,不面向浏览器):
 * model-gateway 等内部服务凭 X-Service-Key 换取用户鉴权快照。
 *
 * 权限解析规则(个人绑定覆盖职级绑定、超管全通)只在 NestJS 实现一次,
 * 消除原先 TS/Java 双实现人工同步(R1),Java 侧不再直读
 * users/permissions/job_level_permissions/user_permissions 四张表(D1 读收口)。
 * 缓存语义:走 UsersService.loadAuthContext 的 30s 快照缓存,
 * NestJS 侧权限/用户写操作后主动失效,消费方最迟 30s 收敛。
 */
@Controller('internal/auth')
export class InternalAuthController {
  constructor(
    private readonly usersService: UsersService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Get('context')
  async context(
    @Headers('x-service-key') serviceKey: string,
    @Query('userId') userId: string,
  ) {
    // 分级密钥:INTERNAL_SERVICE_KEYS 映射命中任意服务即放行
    // (未配置时回退 NESTJS_SERVICE_KEY 单密钥,见 internal-keys.ts)
    if (!matchInternalService(serviceKey, this.config)) {
      throw new UnauthorizedException('Invalid service key');
    }
    if (!userId) {
      throw new BadRequestException('userId is required');
    }
    const ctx = await this.usersService.loadAuthContext(userId);
    if (!ctx) {
      throw new UnauthorizedException('用户不存在');
    }
    const { user, codes } = ctx;
    return {
      userId: user.id,
      username: user.username,
      displayName: user.displayName ?? null,
      email: user.email ?? null,
      avatar: user.avatar ?? null,
      isSuperAdmin: user.isSuperAdmin,
      status: user.status,
      deptPosition: user.deptPosition,
      jobLevelId: user.jobLevel?.id ?? null,
      departmentId: user.department?.id ?? null,
      lastLoginAt: user.lastLoginAt ?? null,
      // 网关侧用它和 JWT iat 比较,改密后旧 token 立即失效
      passwordChangedAt: user.passwordChangedAt ?? null,
      permissionCodes: [...codes],
    };
  }
}
