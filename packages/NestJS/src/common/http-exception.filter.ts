import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { defaultErrorCodeForStatus, UnifiedErrorBody } from './error-codes';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.destroyed) {
      return;
    }
    if (response.headersSent) {
      if (!response.writableEnded) response.end();
      return;
    }
    const request = host.switchToHttp().getRequest<Request>();
    const status = exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const body = exception instanceof HttpException ? exception.getResponse() : null;
    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.originalUrl}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }
    // OpenAI 兼容形态(error 为对象)与 Java 形态(errCode)原样透传:
    // 前端与 SDK 按各自的协议解析,不能被统一包装覆盖
    if (body && typeof body === 'object' && this.isPassthrough(body)) {
      response.status(status).json(body);
      return;
    }
    // 已是统一形态({ code: 'AUTH_*', message, data })时原样下发
    if (body && typeof body === 'object' && typeof (body as { code?: unknown }).code === 'string') {
      const unified = body as unknown as UnifiedErrorBody;
      response.status(status).json({
        code: unified.code,
        message: unified.message ?? '请求失败',
        data: unified.data ?? null,
      });
      return;
    }
    const rawMessage = typeof body === 'string' ? body : (body as { message?: unknown } | null)?.message;
    const message = Array.isArray(rawMessage) ? rawMessage.join('; ') : String(rawMessage ?? '服务器内部错误');
    response.status(status).json({
      code: defaultErrorCodeForStatus(status),
      message,
      data: null,
    });
  }

  /**
   * 判断是否需要原样透传:
   * - `errCode` 存在 → Java 网关统一格式
   * - `error` 为对象 → OpenAI 兼容格式
   * NestJS 内建异常里 `error` 是字符串(如 'Bad Request'),不属于透传形态,
   * 会被收敛成本服务的统一错误码格式。
   */
  private isPassthrough(body: object): boolean {
    if ('errCode' in body) {
      return true;
    }
    const error = (body as { error?: unknown }).error;
    return typeof error === 'object' && error !== null;
  }
}
