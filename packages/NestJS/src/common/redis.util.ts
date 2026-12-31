import type { ConfigService } from '@nestjs/config';
import type { RedisOptions } from 'ioredis';

/** Redis 是否启用(未配置时保持单实例进程内存实现) */
export function isRedisEnabled(config: ConfigService): boolean {
  return (config.get<string>('REDIS_ENABLED') ?? 'false') === 'true';
}

/** 统一的 Redis 连接参数,避免限流/防爆破/缓存失效各写一套 */
export function redisOptions(
  config: ConfigService,
  overrides: RedisOptions = {},
): RedisOptions {
  const password = config.get<string>('REDIS_PASSWORD');
  return {
    host: config.get<string>('REDIS_HOST') || 'localhost',
    port: Number(config.get<string>('REDIS_PORT') || 6379),
    db: Number(config.get<string>('REDIS_DB') || 0),
    ...(password ? { password } : {}),
    connectTimeout: 2_000,
    maxRetriesPerRequest: 1,
    ...overrides,
  };
}
