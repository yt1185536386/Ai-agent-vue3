package com.v3agent.gateway.ratelimit;

import lombok.extern.slf4j.Slf4j;

import java.util.function.Supplier;

/**
 * 限流存储故障转移装饰器(H1 降级层):
 * Redis 正常时全部走主实现(跨实例一致语义);
 * Redis 抛异常(宕机/网络抖动)时自动切换到本地实现 —— 请求不因存储层故障而失败,
 * 代价仅是降级期间退化为单实例内存语义(各实例各自计数);恢复后自动切回 Redis。
 * 冷却期内直接走本地,避免每个请求都承受一次连接超时;冷却结束自动探活,
 * 探活成功即清零冷却。并发下最坏情况是冷却期内多几次失败重试,无正确性影响。
 */
@Slf4j
public class FailoverRateLimitStore implements RateLimitStore {

    private final RateLimitStore primary;
    private final RateLimitStore fallback;
    private final long retryCooldownMs;
    /** 0 = Redis 视为可用;>0 = 该时间戳之前直接走本地 */
    private volatile long redisRetryAt = 0L;

    public FailoverRateLimitStore(RateLimitStore primary, RateLimitStore fallback) {
        this(primary, fallback, 30_000L);
    }

    /** 测试用:可自定义冷却时长 */
    FailoverRateLimitStore(RateLimitStore primary, RateLimitStore fallback, long retryCooldownMs) {
        this.primary = primary;
        this.fallback = fallback;
        this.retryCooldownMs = retryCooldownMs;
    }

    private <T> T call(String op, Supplier<T> redisCall, Supplier<T> localCall) {
        if (System.currentTimeMillis() < redisRetryAt) {
            return localCall.get();
        }
        try {
            T result = redisCall.get();
            redisRetryAt = 0L;
            return result;
        } catch (Exception e) {
            boolean firstFailure = redisRetryAt == 0L;
            redisRetryAt = System.currentTimeMillis() + retryCooldownMs;
            if (firstFailure) { // 冷却期内不刷告警日志
                log.warn("Redis 限流存储不可用,降级到本地实现({}s 后自动探活): op={} err={}",
                        retryCooldownMs / 1000, op, e.getMessage());
            }
            return localCall.get();
        }
    }

    @Override
    public boolean tryConsume(String bucketKey, long capacityPerMinute, long cost) {
        return call("tryConsume",
                () -> primary.tryConsume(bucketKey, capacityPerMinute, cost),
                () -> fallback.tryConsume(bucketKey, capacityPerMinute, cost));
    }

    @Override
    public void consumeAllowDebt(String bucketKey, long capacityPerMinute, long cost) {
        call("consumeAllowDebt",
                () -> { primary.consumeAllowDebt(bucketKey, capacityPerMinute, cost); return null; },
                () -> { fallback.consumeAllowDebt(bucketKey, capacityPerMinute, cost); return null; });
    }

    @Override
    public void refund(String bucketKey, long capacityPerMinute, long amount) {
        call("refund",
                () -> { primary.refund(bucketKey, capacityPerMinute, amount); return null; },
                () -> { fallback.refund(bucketKey, capacityPerMinute, amount); return null; });
    }

    @Override
    public void evictPolicy(String policyId) {
        call("evictPolicy",
                () -> { primary.evictPolicy(policyId); return null; },
                () -> { fallback.evictPolicy(policyId); return null; });
    }
}
