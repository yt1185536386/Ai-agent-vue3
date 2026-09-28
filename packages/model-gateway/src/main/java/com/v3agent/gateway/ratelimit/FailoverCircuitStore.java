package com.v3agent.gateway.ratelimit;

import lombok.extern.slf4j.Slf4j;

import java.util.function.Supplier;

/**
 * 熔断存储故障转移装饰器(H1 降级层),语义与 {@link FailoverRateLimitStore} 一致:
 * Redis 正常走主实现(全局状态机,跨实例只放一个 HALF_OPEN 试探);
 * Redis 故障时降级到本地实现(各实例各自熔断,粒度变粗但不失保护);
 * 冷却期(默认 30s)结束自动探活恢复。降级期间本地熔断状态与 Redis 不互相同步,
 * 恢复瞬间以 Redis 状态为准 —— 属于可接受的短暂语义回退。
 */
@Slf4j
public class FailoverCircuitStore implements CircuitStore {

    private final CircuitStore primary;
    private final CircuitStore fallback;
    private final long retryCooldownMs;
    private volatile long redisRetryAt = 0L;

    public FailoverCircuitStore(CircuitStore primary, CircuitStore fallback) {
        this(primary, fallback, 30_000L);
    }

    /** 测试用:可自定义冷却时长 */
    FailoverCircuitStore(CircuitStore primary, CircuitStore fallback, long retryCooldownMs) {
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
            if (firstFailure) {
                log.warn("Redis 熔断存储不可用,降级到本地实现({}s 后自动探活): op={} err={}",
                        retryCooldownMs / 1000, op, e.getMessage());
            }
            return localCall.get();
        }
    }

    @Override
    public boolean allowRequest(String bucketKey, int openSeconds) {
        return call("allowRequest",
                () -> primary.allowRequest(bucketKey, openSeconds),
                () -> fallback.allowRequest(bucketKey, openSeconds));
    }

    @Override
    public Double record(String bucketKey, int windowSeconds, int failureRateThreshold, int openSeconds, boolean success) {
        return call("record",
                () -> primary.record(bucketKey, windowSeconds, failureRateThreshold, openSeconds, success),
                () -> fallback.record(bucketKey, windowSeconds, failureRateThreshold, openSeconds, success));
    }

    @Override
    public String stateOf(String bucketKey) {
        return call("stateOf",
                () -> primary.stateOf(bucketKey),
                () -> fallback.stateOf(bucketKey));
    }

    @Override
    public void evictPolicy(String policyId) {
        call("evictPolicy",
                () -> { primary.evictPolicy(policyId); return null; },
                () -> { fallback.evictPolicy(policyId); return null; });
    }
}
