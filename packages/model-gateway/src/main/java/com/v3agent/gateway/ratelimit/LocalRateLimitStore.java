package com.v3agent.gateway.ratelimit;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 进程内存令牌桶(原 RateLimiter 内嵌逻辑原样迁出):
 * 单实例部署的默认实现,行为与 Redis 版逐语义对齐。
 */
public class LocalRateLimitStore implements RateLimitStore {

    private static final class TokenBucket {
        private final long capacityPerMinute;
        private double tokens;
        private long lastRefillNanos;

        TokenBucket(long capacityPerMinute) {
            this.capacityPerMinute = capacityPerMinute;
            this.tokens = capacityPerMinute;
            this.lastRefillNanos = System.nanoTime();
        }

        synchronized boolean tryConsume(long cost) {
            refill();
            if (tokens >= cost) {
                tokens -= cost;
                return true;
            }
            return false;
        }

        synchronized void consumeAllowDebt(long cost) {
            refill();
            tokens -= cost;
        }

        synchronized void refund(long amount) {
            refill();
            tokens = Math.min(capacityPerMinute, tokens + amount);
        }

        private void refill() {
            long now = System.nanoTime();
            double perNano = capacityPerMinute / 60_000_000_000.0;
            tokens = Math.min(capacityPerMinute, tokens + (now - lastRefillNanos) * perNano);
            lastRefillNanos = now;
        }
    }

    private final Map<String, TokenBucket> buckets = new ConcurrentHashMap<>();

    private TokenBucket bucketFor(String bucketKey, long capacityPerMinute) {
        return buckets.compute(bucketKey, (k, old) ->
                (old == null || old.capacityPerMinute != capacityPerMinute) ? new TokenBucket(capacityPerMinute) : old);
    }

    @Override
    public boolean tryConsume(String bucketKey, long capacityPerMinute, long cost) {
        return bucketFor(bucketKey, capacityPerMinute).tryConsume(cost);
    }

    @Override
    public void consumeAllowDebt(String bucketKey, long capacityPerMinute, long cost) {
        bucketFor(bucketKey, capacityPerMinute).consumeAllowDebt(cost);
    }

    @Override
    public void refund(String bucketKey, long capacityPerMinute, long amount) {
        bucketFor(bucketKey, capacityPerMinute).refund(amount);
    }

    @Override
    public void evictPolicy(String policyId) {
        buckets.keySet().removeIf(k -> k.startsWith(policyId + ":"));
    }
}
