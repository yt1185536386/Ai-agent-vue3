package com.v3agent.gateway.ratelimit;

/**
 * 限流令牌桶存储抽象(H1 Redis 化):
 * 同一语义两套实现 —— LocalRateLimitStore(进程内存,单实例默认)
 * 与 RedisRateLimitStore(Lua 原子令牌桶,多实例部署时启用)。
 * key 约定: 由 RateLimiter 生成的 "policyId:qpm|tpm:targetKey"。
 */
public interface RateLimitStore {

    /** 尝试消费;令牌不足返回 false(不扣减) */
    boolean tryConsume(String bucketKey, long capacityPerMinute, long cost);

    /** 结算补扣:允许扣成负数(欠费),保证长期均值不超标 */
    void consumeAllowDebt(String bucketKey, long capacityPerMinute, long cost);

    /** 退还预扣:加回令牌,封顶容量 */
    void refund(String bucketKey, long capacityPerMinute, long amount);

    /** 策略删除后清理该策略的所有桶 */
    void evictPolicy(String policyId);
}
