import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import type { NextFunction, Request, Response } from 'express';
import { isRedisEnabled, redisOptions } from './redis.util';

/**
 * 全局限流(按客户端 IP,固定窗口):
 * - REDIS_ENABLED=true 时所有 NestJS 实例共享同一计数;
 * - Redis 不可用时降级为进程内限流并告警,缓存故障不直接拖垮服务;
 * - 模型网关的 QPM/TPM 保护模型调用路径,本中间件兜底其余 API 防刷。
 */
const WINDOW_MS = 60_000;

/** 原子计数 + 首次设置窗口 TTL,返回当前计数与剩余毫秒 */
const EVAL_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  ttl = tonumber(ARGV[2])
end
return {current, ttl}
`;

interface Bucket {
  count: number;
  resetAt: number;
}

@Injectable()
export class RateLimitService implements OnModuleDestroy {
  private readonly logger = new Logger(RateLimitService.name);
  private readonly limit: number;
  private readonly buckets = new Map<string, Bucket>();
  private readonly cleaner: ReturnType<typeof setInterval>;
  private readonly redis: Redis | null;
  private lastRedisWarnAt = 0;

  constructor(config: ConfigService) {
    this.limit = Number(config.get<string>('RATE_LIMIT_RPM')) || 300;
    // 定期清理过期桶,防内存膨胀(无定时器句柄泄漏:unref)
    this.cleaner = setInterval(() => {
      const now = Date.now();
      for (const [key, bucket] of this.buckets) {
        if (bucket.resetAt < now) this.buckets.delete(key);
      }
    }, 5 * WINDOW_MS);
    (this.cleaner as { unref?: () => void }).unref?.();

    if (isRedisEnabled(config)) {
      this.redis = new Redis(
        redisOptions(config, { enableOfflineQueue: false }),
      );
      // 连接错误由请求路径降级处理,这里只避免未监听的 error 事件打挂进程
      this.redis.on('error', () => undefined);
      this.redis.on('ready', () => {
        this.logger.log('全局限流已切换为 Redis 共享计数');
      });
    } else {
      this.redis = null;
    }
  }

  readonly middleware = (
    req: Request,
    res: Response,
    next: NextFunction,
  ): void => {
    if (!this.redis) {
      this.consumeLocal(req, res, next);
      return;
    }
    void this.consumeRedis(req, res, next);
  };

  private async consumeRedis(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    const now = Date.now();
    const windowStart = Math.floor(now / WINDOW_MS) * WINDOW_MS;
    const ttlMs = WINDOW_MS - (now - windowStart);
    const key = `rl:nest:${req.ip || 'unknown'}:${windowStart}`;
    try {
      const result = (await this.redis!.eval(
        EVAL_SCRIPT,
        1,
        key,
        String(this.limit),
        String(ttlMs),
      )) as [number, number];
      const count = Number(result?.[0] ?? 0);
      const ttl = Number(result?.[1] ?? ttlMs);
      if (count > this.limit) {
        this.reject(res, ttl);
        return;
      }
      next();
    } catch (error) {
      const nowTs = Date.now();
      if (nowTs - this.lastRedisWarnAt > 30_000) {
        this.lastRedisWarnAt = nowTs;
        this.logger.warn(
          `Redis 限流不可用,降级为本地限流: ${this.describeError(error)}`,
        );
      }
      this.consumeLocal(req, res, next);
    }
  }

  private consumeLocal(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    const key = req.ip || 'unknown';
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      bucket = { count: 0, resetAt: now + WINDOW_MS };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > this.limit) {
      this.reject(res, bucket.resetAt - now);
      return;
    }
    next();
  }

  private reject(res: Response, ttlMs: number): void {
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    res
      .status(429)
      .setHeader('Retry-After', Math.max(1, Math.ceil(ttlMs / 1000)))
      .json({
        error: {
          message: '请求过于频繁,请稍后再试',
          type: 'rate_limit_exceeded',
        },
      });
  }

  private describeError(error: unknown): string {
    return (
      (error as { cause?: { code?: string } })?.cause?.code ??
      (error as Error)?.message ??
      String(error)
    );
  }

  onModuleDestroy(): void {
    clearInterval(this.cleaner);
    this.redis?.disconnect();
  }
}
