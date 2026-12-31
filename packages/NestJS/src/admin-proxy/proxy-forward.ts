import { HttpException, Logger } from '@nestjs/common';
import type { Request, Response as ExpressResponse } from 'express';
import { pipeSseWithFallback } from '../common/sse-forward.util';
import { UpstreamClient } from '../common/upstream-client';

export interface ProxyForwardOptions {
  /** 上游服务基地址(如 http://localhost:26015) */
  baseUrl: string;
  /** 上游不可达时返回给前端的错误文案前缀 */
  unreachableLabel: string;
  /** 额外注入的内部头(如 X-Service-Key / X-User-Id),优先级高于透传头 */
  extraHeaders?: Record<string, string>;
  /** 统一上游客户端(超时/断连取消/错误转换) */
  client: UpstreamClient;
}

/**
 * 管理端统一入口的通用反代转发:把请求原样转发到上游服务。
 * - 路径直接复用 req.originalUrl(含 query),上游路径与代理路径一致,无需改写;
 * - 透传 Authorization(上游自行验签 JWT)与 X-Request-Id;
 *   剥离 host/cookie/content-length 等由 fetch 重新生成的头;
 * - 响应按 content-type 分流:text/event-stream 走 SSE 兜底管道,其余缓存全文透传;
 * - 上游不可达时返回 502 JSON,不裸 500。
 */
export async function proxyForward(
  req: Request,
  res: ExpressResponse,
  logger: Logger,
  options: ProxyForwardOptions,
): Promise<void> {
  const url = `${options.baseUrl.replace(/\/+$/, '')}${req.originalUrl}`;
  const headers: Record<string, string> = {
    'Content-Type': (req.headers['content-type'] as string) ?? 'application/json',
    ...(req.headers.authorization
      ? { Authorization: String(req.headers.authorization) }
      : {}),
    ...options.extraHeaders,
  };
  const requestId = (req as Request & { requestId?: string }).requestId;
  if (requestId) {
    headers['X-Request-Id'] = requestId;
  }

  const method = req.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';

  let upstream: globalThis.Response;
  try {
    upstream = await options.client.fetch(url, {
      method,
      headers,
      ...(hasBody ? { body: JSON.stringify(req.body ?? {}) } : {}),
      request: req,
      label: options.unreachableLabel.replace(/连接失败$/, ''),
    });
  } catch (error) {
    const status =
      error instanceof HttpException ? error.getStatus() : 502;
    const body =
      error instanceof HttpException ? error.getResponse() : null;
    const message =
      (typeof body === 'object' && body && 'error' in body
        ? (body as { error?: { message?: string } }).error?.message
        : undefined) ??
      (error as Error)?.message ??
      options.unreachableLabel;
    logger.error(`${options.unreachableLabel} ${url}: ${message}`);
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    res.status(status).json({ code: status, message, data: null });
    return;
  }

  const contentType = upstream.headers.get('content-type') ?? 'application/json';
  res.status(upstream.status);
  res.setHeader('Content-Type', contentType);
  if (contentType.includes('text/event-stream') && upstream.body) {
    // 防御性复用 SSE 兜底管道(当前管理接口均为 JSON,若上游将来提供流式接口则自动适配)
    pipeSseWithFallback(upstream, res, logger);
    return;
  }
  res.send(await upstream.text());
}
