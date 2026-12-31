import {
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY } from './public.decorator';
import { matchInternalService } from './internal-keys';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(
    private reflector: Reflector,
    private config: ConfigService,
  ) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }
    // 内部服务(ai-service/gateway)模拟身份调用:分级密钥(INTERNAL_SERVICE_KEYS)
    // 或旧 NESTJS_SERVICE_KEY + X-User-Id,跳过 JWT,
    // 由 PermissionGuard 从 DB 加载该用户并做权限校验
    const req = context.switchToHttp().getRequest();
    const serviceKey = req.headers['x-service-key'];
    const impersonateId = req.headers['x-user-id'];
    if (
      typeof impersonateId === 'string' &&
      impersonateId &&
      matchInternalService(serviceKey, this.config)
    ) {
      req.user = { userId: impersonateId, username: '' };
      // 标记服务密钥调用:X-HITL 审批标记等仅供内部服务使用的头以此为准,
      // 浏览器直调伪造这些头不能污染审计标签
      (req as unknown as { serviceCall?: boolean }).serviceCall = true;
      return true;
    }
    return super.canActivate(context);
  }

  handleRequest(err: any, user: any) {
    if (err || !user) {
      throw err || new UnauthorizedException('未登录或 Token 无效');
    }
    return user;
  }
}
