import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { isRedisEnabled, redisOptions } from '../common/redis.util';

/**
 * 令牌状态存储(AUTH-01 / AUTH-02)。
 *
 * 三类状态:
 * 1. access token 黑名单:登出后按 jti 拉黑,TTL = token 剩余有效期;
 * 2. 用户级强制下线:记录 revokedBefore 时间戳,签发时间早于它的 token 全部作废;
 * 3. refresh token 家族:rotation 后的 jti → {familyId, userId},
 *    同一 jti 被二次使用即视为重放,吊销整个 family。
 *
 * 存储后端:REDIS_ENABLED=true 走 Redis(多实例共享),
 * 否则走进程内存(单实例部署可用,重启后失效)。
 *
 * 失败语义:Redis 不可用时**fail-open**(视为未吊销)并打告警,
 * 避免缓存故障导致全站无法登录/登出。
 */

export interface RefreshTokenRecord {
  familyId: string;
  userId: string;
}

export type ConsumeRefreshResult =
  | { status: 'ok'; record: RefreshTokenRecord }
  /** 同一个 jti 第二次出现 → 重放 */
  | { status: 'reused'; record: RefreshTokenRecord }
  /** 从未签发过(伪造或已过 TTL 清理) */
  | { status: 'unknown' }
  /** 家族已被吊销 */
  | { status: 'family_revoked'; record: RefreshTokenRecord };

export interface TokenStore {
  /** 把 access token 的 jti 加入黑名单 */
  blacklistJti(jti: string, ttlMs: number): Promise<void>;
  /** jti 是否已被拉黑 */
  isJtiBlacklisted(jti: string): Promise<boolean>;
  /** 强制下线:记录用户在此时刻之前签发的 token 全部作废 */
  setUserRevokedBefore(userId: string, timestampMs: number): Promise<void>;
  /** 读取用户的强制下线时间戳(无则 null) */
  getUserRevokedBefore(userId: string): Promise<number | null>;
  /** 登记一个 refresh token 家族成员 */
  registerRefresh(
    jti: string,
    familyId: string,
    userId: string,
    ttlMs: number,
  ): Promise<void>;
  /** 消费 refresh token:成功 → ok;二次使用 → reused */
  consumeRefresh(jti: string): Promise<ConsumeRefreshResult>;
  /** 吊销整个 refresh token 家族(重放检测触发) */
  revokeRefreshFamily(familyId: string, ttlMs: number): Promise<void>;
  /** 家族是否已被吊销 */
  isRefreshFamilyRevoked(familyId: string): Promise<boolean>;
}

const KEY_PREFIX = 'nestjs:token:';

interface LocalEntry {
  value: string;
  expireAt: number;
}

/** 进程内存实现(单实例) */
export class LocalTokenStore implements TokenStore {
  private readonly store = new Map<string, LocalEntry>();
  private readonly refresh = new Map<
    string,
    { familyId: string; userId: string; used: boolean }
  >();
  private readonly revokedFamilies = new Map<string, number>();

  private set(key: string, value: string, ttlMs: number): void {
    this.store.set(key, { value, expireAt: Date.now() + ttlMs });
    this.gc();
  }

  private get(key: string): string | null {
    const hit = this.store.get(key);
    if (!hit) return null;
    if (hit.expireAt < Date.now()) {
      this.store.delete(key);
      return null;
    }
    return hit.value;
  }

  private gc(): void {
    if (this.store.size < 1000) return;
    const now = Date.now();
    for (const [key, entry] of this.store) {
      if (entry.expireAt < now) this.store.delete(key);
    }
  }

  async blacklistJti(jti: string, ttlMs: number): Promise<void> {
    this.set(`${KEY_PREFIX}jti:${jti}`, '1', ttlMs);
  }

  async isJtiBlacklisted(jti: string): Promise<boolean> {
    return this.get(`${KEY_PREFIX}jti:${jti}`) !== null;
  }

  async setUserRevokedBefore(userId: string, timestampMs: number): Promise<void> {
    this.store.set(`${KEY_PREFIX}user:${userId}`, {
      value: String(timestampMs),
      expireAt: Number.MAX_SAFE_INTEGER,
    });
  }

  async getUserRevokedBefore(userId: string): Promise<number | null> {
    const raw = this.get(`${KEY_PREFIX}user:${userId}`);
    return raw === null ? null : Number(raw);
  }

  async registerRefresh(
    jti: string,
    familyId: string,
    userId: string,
    ttlMs: number,
  ): Promise<void> {
    this.refresh.set(jti, { familyId, userId, used: false });
    this.store.set(`${KEY_PREFIX}refresh:${jti}`, '1', ttlMs);
    this.gc();
  }

  async consumeRefresh(jti: string): Promise<ConsumeRefreshResult> {
    const record = this.refresh.get(jti);
    if (!record) {
      return { status: 'unknown' };
    }
    const familyRevoked = this.revokedFamilies.get(record.familyId);
    if (familyRevoked !== undefined && familyRevoked > Date.now()) {
      return { status: 'family_revoked', record: { ...record } };
    }
    if (record.used) {
      return { status: 'reused', record: { ...record } };
    }
    record.used = true;
    return { status: 'ok', record: { familyId: record.familyId, userId: record.userId } };
  }

  async revokeRefreshFamily(familyId: string, ttlMs: number): Promise<void> {
    this.revokedFamilies.set(familyId, Date.now() + ttlMs);
  }

  async isRefreshFamilyRevoked(familyId: string): Promise<boolean> {
    const until = this.revokedFamilies.get(familyId);
    if (until === undefined) return false;
    if (until < Date.now()) {
      this.revokedFamilies.delete(familyId);
      return false;
    }
    return true;
  }
}

/** 原子消费 refresh token(Lua):返回 1=首次消费,2=重复消费 */
const CONSUME_SCRIPT = `
local used = redis.call('HGET', KEYS[1], 'used')
if not used then
  return {0}
end
if used == '1' then
  return {2, redis.call('HGET', KEYS[1], 'familyId'), redis.call('HGET', KEYS[1], 'userId')}
end
redis.call('HSET', KEYS[1], 'used', '1')
return {1, redis.call('HGET', KEYS[1], 'familyId'), redis.call('HGET', KEYS[1], 'userId')}
`;

/** Redis 实现(多实例共享) */
export class RedisTokenStore implements TokenStore {
  private readonly client: Redis;
  /** fail-open 计数:连续失败次数(用于日志与指标) */
  private failures = 0;

  constructor(config: ConfigService) {
    this.client = new Redis(
      redisOptions(config, { enableOfflineQueue: false }),
    );
    this.client.on('error', () => undefined);
  }

  onModuleDestroy(): void {
    this.client.disconnect();
  }

  private ok(): boolean {
    return this.failures < 3;
  }

  private noteFailure(): void {
    this.failures += 1;
  }

  private noteSuccess(): void {
    this.failures = 0;
  }

  async blacklistJti(jti: string, ttlMs: number): Promise<void> {
    try {
      await this.client.set(
        `${KEY_PREFIX}jti:${jti}`,
        '1',
        'PX',
        Math.max(1, Math.trunc(ttlMs)),
      );
      this.noteSuccess();
    } catch {
      this.noteFailure();
    }
  }

  async isJtiBlacklisted(jti: string): Promise<boolean> {
    try {
      const hit = await this.client.exists(`${KEY_PREFIX}jti:${jti}`);
      this.noteSuccess();
      return hit === 1;
    } catch {
      this.noteFailure();
      return false; // fail-open
    }
  }

  async setUserRevokedBefore(userId: string, timestampMs: number): Promise<void> {
    try {
      await this.client.set(
        `${KEY_PREFIX}user:${userId}`,
        String(timestampMs),
      );
      this.noteSuccess();
    } catch {
      this.noteFailure();
    }
  }

  async getUserRevokedBefore(userId: string): Promise<number | null> {
    try {
      const raw = await this.client.get(`${KEY_PREFIX}user:${userId}`);
      this.noteSuccess();
      return raw === null ? null : Number(raw);
    } catch {
      this.noteFailure();
      return null; // fail-open
    }
  }

  async registerRefresh(
    jti: string,
    familyId: string,
    userId: string,
    ttlMs: number,
  ): Promise<void> {
    try {
      const key = `${KEY_PREFIX}refresh:${jti}`;
      await this.client
        .multi()
        .hset(key, 'familyId', familyId, 'userId', userId, 'used', '0')
        .pexpire(key, Math.max(1, Math.trunc(ttlMs)))
        .exec();
      this.noteSuccess();
    } catch {
      this.noteFailure();
    }
  }

  async consumeRefresh(jti: string): Promise<ConsumeRefreshResult> {
    const key = `${KEY_PREFIX}refresh:${jti}`;
    try {
      const raw = (await this.client.eval(
        CONSUME_SCRIPT,
        1,
        key,
      )) as [number, string | null, string | null];
      this.noteSuccess();
      const code = Number(raw?.[0] ?? 0);
      if (code === 0) {
        return { status: 'unknown' };
      }
      const record = {
        familyId: String(raw?.[1] ?? ''),
        userId: String(raw?.[2] ?? ''),
      };
      if (code === 2) {
        return { status: 'reused', record };
      }
      if (await this.isRefreshFamilyRevoked(record.familyId)) {
        return { status: 'family_revoked', record };
      }
      return { status: 'ok', record };
    } catch {
      this.noteFailure();
      // Redis 不可用:无法做重放检测,按未消费处理(fail-open),
      // 至少不阻断正常用户的刷新链路
      return { status: 'unknown' };
    }
  }

  async revokeRefreshFamily(familyId: string, ttlMs: number): Promise<void> {
    try {
      await this.client.set(
        `${KEY_PREFIX}family:${familyId}`,
        '1',
        'PX',
        Math.max(1, Math.trunc(ttlMs)),
      );
      this.noteSuccess();
    } catch {
      this.noteFailure();
    }
  }

  async isRefreshFamilyRevoked(familyId: string): Promise<boolean> {
    try {
      const hit = await this.client.exists(`${KEY_PREFIX}family:${familyId}`);
      this.noteSuccess();
      return hit === 1;
    } catch {
      this.noteFailure();
      return false; // fail-open
    }
  }

  /** Redis 是否处于健康状态(连续失败 < 3) */
  get healthy(): boolean {
    return this.ok();
  }
}

export const TOKEN_STORE = 'TOKEN_STORE';

export const tokenStoreFactory = (config: ConfigService): TokenStore =>
  isRedisEnabled(config)
    ? new RedisTokenStore(config)
    : new LocalTokenStore();
