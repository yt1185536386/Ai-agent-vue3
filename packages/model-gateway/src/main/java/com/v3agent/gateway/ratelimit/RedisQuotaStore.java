package com.v3agent.gateway.ratelimit;

import org.springframework.data.redis.core.StringRedisTemplate;

import java.util.concurrent.TimeUnit;

/**
 * 日配额计数:Redis 实现(多实例共享)。
 * key 含日期(quota:d:yyyy-MM-dd|userId),INCRBY 原子自增,
 * TTL 3 天(跨天自然失效,保留两天供对账查询)。
 */
public class RedisQuotaStore implements QuotaStore {

    private static final long TTL_DAYS = 3;

    private final StringRedisTemplate redis;

    public RedisQuotaStore(StringRedisTemplate redis) {
        this.redis = redis;
    }

    private String key(String key) {
        return "quota:d:" + key;
    }

    @Override
    public long addAndGet(String key, long delta) {
        Long v = redis.opsForValue().increment(key(key), delta);
        redis.expire(key(key), TTL_DAYS, TimeUnit.DAYS);
        return v == null ? 0 : v;
    }

    @Override
    public long get(String key) {
        String v = redis.opsForValue().get(key(key));
        if (v == null) {
            return 0;
        }
        try {
            return Long.parseLong(v);
        } catch (NumberFormatException e) {
            return 0;
        }
    }
}
