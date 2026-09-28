package com.v3agent.gateway.ratelimit;

/**
 * 熔断状态存储抽象(H1 Redis 化):
 * LocalCircuitStore(进程内存,单实例默认)与 RedisCircuitStore(跨实例共享状态机)。
 * key 约定: 由 CircuitBreaker 生成的 "policyId:channelId"。
 */
public interface CircuitStore {

    /**
     * 熔断中返回 false;OPEN 且冷却结束则原子切换为 HALF_OPEN 并放行本次试探。
     * Redis 实现下"只放一个试探请求"是跨实例全局语义。
     */
    boolean allowRequest(String bucketKey, int openSeconds);

    /**
     * 记录一次调用结果并推进状态机。
     * @return 本次记录导致熔断打开时的窗口失败率(%);未打开返回 null
     */
    Double record(String bucketKey, int windowSeconds, int failureRateThreshold, int openSeconds, boolean success);

    /** 供看板展示: CLOSED / OPEN / HALF_OPEN */
    String stateOf(String bucketKey);

    /** 策略删除后清理该策略的所有窗口与状态 */
    void evictPolicy(String policyId);
}
