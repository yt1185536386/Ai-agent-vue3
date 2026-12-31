import { CallHandler, ExecutionContext, Injectable, NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, Observable } from 'rxjs';

export const RAW_RESPONSE_KEY = 'rawResponse';
export const RawResponse = () => SetMetadata(RAW_RESPONSE_KEY, true);

@Injectable()
export class ApiResponseInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const raw = this.reflector.getAllAndOverride<boolean>(RAW_RESPONSE_KEY, [
      context.getHandler(), context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest();
    const path = String(request.originalUrl ?? request.url ?? '');
    const compatibilityPath = path.startsWith('/nestjs/');
    // /auth 登录/刷新、/health 探活、/v1 协议接口、/api 网关代理、/internal 服务间接口
    // 都必须保持原响应结构;统一包装只用于本服务新增的自有 JSON 接口。
    const protocolPath =
      path.startsWith('/auth') ||
      path.startsWith('/health') ||
      path.startsWith('/v1/') ||
      path.startsWith('/api/') ||
      path.startsWith('/internal/');
    if (raw || compatibilityPath || protocolPath) return next.handle();
    return next.handle().pipe(map((data) => ({ code: 0, message: 'success', data: data ?? null })));
  }
}
