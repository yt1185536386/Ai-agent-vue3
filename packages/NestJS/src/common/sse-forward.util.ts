import { Logger } from '@nestjs/common';
import type { Response } from 'express';
import { Readable } from 'node:stream';

/**
 * 向客户端补发一条 SSE error 事件帧。
 * 帧格式与 ai-service(app/agent/stream.py 的 sse_event)保持一致:
 * `event: error\ndata: {"message":"..."}\n\n`,前端 sse.ts 已处理 error 事件。
 */
export function writeSseError(res: Response, message: string): void {
  if (res.writableEnded) {
    return;
  }
  try {
    res.write(`event: error\ndata: ${JSON.stringify({ message })}\n\n`);
  } catch {
    // 客户端已断开时 res.write 可能抛错,忽略即可
  }
}

/**
 * SSE 流式转发 + 错误兜底:
 * - 上游流中断(下游重启/网络断开)时,向客户端补发 event: error 帧再结束响应,
 *   避免静默断流导致前端表现为无限等待;
 * - 客户端主动断开时销毁上游流,避免悬挂的 fetch 连接。
 * 调用方需已通过 res.status/setHeader('Content-Type', 'text/event-stream') 完成响应头设置。
 */
export function pipeSseWithFallback(
  upstream: globalThis.Response,
  res: Response,
  logger: Logger,
): void {
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  // 关键:必须给流挂 error 处理 —— 上游断流时,Readable 未捕获的
  // 'error' 事件会打挂整个 Node 进程
  const stream = Readable.fromWeb(upstream.body as any);
  stream.on('error', (err) => {
    logger.warn(`SSE 上游流中断,提前结束响应: ${String(err)}`);
    writeSseError(res, '模型服务连接中断,请稍后重试');
    if (!res.writableEnded) {
      res.end();
    }
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
