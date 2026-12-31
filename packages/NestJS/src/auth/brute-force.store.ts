import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { redisOptions } from '../common/redis.util';

/**
 * 登录防爆破存储抽象(H1 Redis 化,与 model-gateway 的限流存储同模式):
 * LocalBruteForceStore(进程内存,单实例默认)与
 * RedisBruteForceStore(多实例共享失败计数,任一节点计入的失败全局可见)。
 * key 约定: AuthService 生成的 "username|ip"。
 *
 * 语义说明: Redis 版以「最后一次失败后 15 分钟」为计数存活期
 * (TTL 随失败刷新),比内存版(计数永久累计,直到登录成功)略宽松,
 * 但换来跨实例一致与自动清理;锁定判定逻辑(≥5 次锁 15 分钟)两边一致。
 */
export interface BruteForceRecord {
  count: number;
  lockedUntil: number;
}

export interface BruteForceStore {
  getRecord(key: string): Promise<BruteForceRecord | null>;
  /** 记一次失败;累计达 maxFails 时设置 lockedUntil */
  recordFail(key: string, maxFails: number, lockMs: number): Promise<void>;
  /** 登录成功后清除记录 */
  clear(key: string): Promise<void>;
}

/** 进程内存版(原 AuthService 内嵌逻辑原样迁出,单实例默认) */
export class LocalBruteForceStore implements BruteForceStore {
  private readonly fails = new Map<string, BruteForceRecord>();

  async getRecord(key: string): Promise<BruteForceRecord | null> {
    return this.fails.get(key) ?? null;
  }

  async recordFail(key: string, maxFails: number, lockMs: number): Promise<void> {
    const rec = this.fails.get(key);
    const count = (rec?.count ?? 0) + 1;
    const lockedUntil = count >= maxFails ? Date.now() + lockMs : 0;
    this.fails.set(key, { count, lockedUntil });
    // 顺带清理已过锁定期的记录,防止 Map 无限增长
    if (this.fails.size > 10_000) {
      const now = Date.now();
      for (const [k, v] of this.fails) {
        if (v.lockedUntil !== 0 && v.lockedUntil < now) {
          this.fails.delete(k);
        }
      }
    }
  }

  async clear(key: string): Promise<void> {
    this.fails.delete(key);
  }
}

/** Redis 版(ioredis): HASH {count, lockedUntil},TTL 随失败刷新 */
export class RedisBruteForceStore implements BruteForceStore {
  private readonly client: Redis;

  constructor(config: ConfigService) {
    // Redis 未就绪时拖住请求无意义,快速失败由调用方兜底为「放行登录尝试」
    this.client = new Redis(
      redisOptions(config, { enableOfflineQueue: false }),
    );
    this.client.on('error', () => {
      // 静默:连接失败时 getRecord 返回 null,登录流程不受阻(降级为不设防)
    });
  }

  onModuleDestroy(): void {
    this.client.disconnect();
  }

  private key(key: string) {
    return 'bfl:' + key;
  }

  async getRecord(key: string): Promise<BruteForceRecord | null> {
    try {
      const raw = await this.client.hgetall(this.key(key));
      if (!raw || !raw.count) {
        return null;
      }
      return { count: Number(raw.count), lockedUntil: Number(raw.lockedUntil ?? 0) };
    } catch {
      return null; // Redis 不可用时按无记录处理,登录流程不受阻
    }
  }

  async recordFail(key: string, maxFails: number, lockMs: number): Promise<void> {
    try {
      const k = this.key(key);
      const count = await this.client.hincrby(k, 'count', 1);
      if (count >= maxFails) {
        await this.client.hset(k, 'lockedUntil', Date.now() + lockMs);
      }
      // 计数存活期 = 锁定窗口:最后一次失败后静默重置
      await this.client.expire(k, Math.ceil(lockMs / 1000));
    } catch {
      // Redis 不可用时放弃计数(降级为不设防),不阻断登录流程
    }
  }

  async clear(key: string): Promise<void> {
    try {
      await this.client.del(this.key(key));
    } catch {
      // 忽略:清除失败最多让用户多输一次密码
    }
  }
}

/** 工厂:REDIS_ENABLED=true 时走 Redis,缺省进程内存(与网关 gateway.redis.enabled 对齐) */
export const bruteForceStoreFactory = (config: ConfigService): BruteForceStore =>
  (config.get('REDIS_ENABLED') ?? 'false') === 'true'
    ? new RedisBruteForceStore(config)
    : new LocalBruteForceStore();

export const BRUTE_FORCE_STORE = 'BRUTE_FORCE_STORE';
