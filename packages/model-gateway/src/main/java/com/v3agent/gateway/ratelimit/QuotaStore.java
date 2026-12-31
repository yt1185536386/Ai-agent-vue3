package com.v3agent.gateway.ratelimit;

/**
 * 日配额计数存储抽象(与 RateLimitStore 的 Redis 化同思路):
 * LocalQuotaStore(进程内存,单实例默认)/ RedisQuotaStore(多实例共享),
 * 由 gateway.redis.enabled 切换,DailyQuota 与调用方零改动。
 */
public interface QuotaStore {

    /** 自增并返回新值 */
    long addAndGet(String key, long delta);

    /** 读取当前值(不存在返回 0) */
    long get(String key);
}
