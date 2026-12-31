import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

export interface UpstreamRequestOptions extends RequestInit {
  request?: Request;
  timeoutMs?: number;
  label?: string;
}

@Injectable()
export class UpstreamClient {
  private readonly logger = new Logger(UpstreamClient.name);

  constructor(private readonly config: ConfigService) {}

  async fetch(url: string, options: UpstreamRequestOptions = {}): Promise<Response> {
    const { request, timeoutMs, label = '上游服务', ...init } = options;
    const configured = timeoutMs ?? Number(this.config.get<string>('UPSTREAM_TIMEOUT_MS') ?? 30_000);
    const timeout = Number.isFinite(configured) && configured > 0 ? configured : 30_000;
    const controller = new AbortController();
    const timeoutError = new Error(`${label}请求超时(${timeout}ms)`);
    const disconnectError = new Error('客户端已断开连接');
    let abortReason: Error | undefined;
    let settled = false;
    const abort = () => {
      abortReason = disconnectError;
      controller.abort(disconnectError);
    };
    const onResponseClose = () => {
      if (!request?.res?.writableEnded) abort();
    };
    const timer = setTimeout(() => {
      abortReason = timeoutError;
      controller.abort(timeoutError);
    }, timeout);

    let onExternalAbort: (() => void) | undefined;
    if (init.signal) {
      if (init.signal.aborted) {
        abortReason =
          init.signal.reason instanceof Error
            ? init.signal.reason
            : new Error('请求已取消');
        controller.abort(abortReason);
      } else {
        onExternalAbort = () => controller.abort(init.signal?.reason);
        init.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    request?.once('aborted', abort);
    request?.res?.once('close', onResponseClose);

    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      settled = true;
      return response;
    } catch (error) {
      const reason = abortReason ?? error;
      if (abortReason === disconnectError) {
        throw new HttpException({ error: { message: disconnectError.message, type: 'client_closed' } }, 499);
      }
      this.logger.error(`${label} ${url}: ${this.describeError(reason)}`);
      const timedOut = abortReason === timeoutError;
      throw new HttpException(
        {
          error: {
            message: timedOut
              ? timeoutError.message
              : `${label}连接失败: ${this.describeError(reason)}`,
            type: timedOut ? 'upstream_timeout' : 'bad_gateway',
          },
        },
        timedOut ? HttpStatus.GATEWAY_TIMEOUT : HttpStatus.BAD_GATEWAY,
      );
    } finally {
      if (!settled) controller.abort();
      clearTimeout(timer);
      if (onExternalAbort && init.signal) {
        init.signal.removeEventListener('abort', onExternalAbort);
      }
      request?.off('aborted', abort);
      request?.res?.off('close', onResponseClose);
    }
  }

  describeError(error: unknown): string {
    return (error as { cause?: { code?: string } })?.cause?.code ??
      (error as Error)?.message ?? String(error);
  }
}
