package com.v3agent.gateway.ratelimit;

import com.v3agent.gateway.alert.RateLimitHitEvent;
import com.v3agent.gateway.common.BizException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

/**
 * 令牌桶限流器: 按 (策略id + 目标key) 维度独立桶。
 * 请求数(QPM)与令牌数(TPM)分别用不同的桶前缀区分。
 * 消费失败时发布 RateLimitHitEvent,供告警模块统计限流命中。
 * H1 Redis 化: 桶状态委托给 RateLimitStore —— 进程内存(默认,单实例)
 * 或 Redis(Lua 原子脚本,多实例共享),由 gateway.redis.enabled 切换,
 * 本类公开 API 与调用方(InvokeService)零改动。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class RateLimiter {

    private final ApplicationEventPublisher eventPublisher;
    private final RateLimitStore store;

    /** 桶 key: policyId:{qpm|tpm}:targetKey(容量不足/未配置时 store 不参与) */
    private String bucketKey(PolicyEntity policy, String targetKey, boolean tokenBucket) {
        return policy.getId() + ":" + (tokenBucket ? "tpm:" : "qpm:") + (targetKey == null ? "" : targetKey);
    }

    /** 该维度未配置上限时直接放行 */
    private Integer limitOf(PolicyEntity policy, boolean tokenBucket) {
        Integer limit = tokenBucket ? policy.getTpm() : policy.getQpm();
        return (limit == null || limit <= 0) ? null : limit;
    }

    /**
     * 按策略尝试消费;不抛异常仅返回 false 的版本供内部组合使用。
     * @param cost 消耗量(请求=1,令牌=实际 token 数)
     */
    public boolean tryAcquire(PolicyEntity policy, String targetKey, long cost, boolean tokenBucket) {
        Integer limit = limitOf(policy, tokenBucket);
        if (limit == null) {
            return true; // 未配置该维度则不限制
        }
        boolean ok = store.tryConsume(bucketKey(policy, targetKey, tokenBucket), limit, cost);
        if (!ok) {
            log.debug("限流命中: policy={} target={} token={}", policy.getName(), targetKey, tokenBucket);
            eventPublisher.publishEvent(
                    new RateLimitHitEvent(this, policy.getId(), policy.getTargetType(), targetKey, tokenBucket));
        }
        return ok;
    }

    /** QPM 消费,超限抛 429 */
    public void acquireOrThrow(PolicyEntity policy, String targetKey) {
        if (!tryAcquire(policy, targetKey, 1, false)) {
            throw BizException.rateLimited("触发限流策略[" + policy.getName() + "],请求超出每分钟上限");
        }
    }

    /** TPM 预扣: 按估算成本消费,不足抛 429(请求不发往上游) */
    public void acquireTpmOrThrow(PolicyEntity policy, String targetKey, long estimatedTokens) {
        if (!tryAcquire(policy, targetKey, estimatedTokens, true)) {
            throw BizException.rateLimited("触发限流策略[" + policy.getName() + "],预估令牌超出每分钟上限");
        }
    }

    /** TPM 结算补扣: 实际用量超过预扣时追扣,允许欠费(扣成负数) */
    public void consumeTpmAllowDebt(PolicyEntity policy, String targetKey, long cost) {
        Integer limit = limitOf(policy, true);
        if (limit != null) {
            store.consumeAllowDebt(bucketKey(policy, targetKey, true), limit, cost);
        }
    }

    /** TPM 退还: 预扣多于实际消耗(或调用失败)时加回 */
    public void refundTpm(PolicyEntity policy, String targetKey, long amount) {
        Integer limit = limitOf(policy, true);
        if (limit != null) {
            store.refund(bucketKey(policy, targetKey, true), limit, amount);
        }
    }

    /** 策略删除后清理对应桶 */
    public void evict(String policyId) {
        store.evictPolicy(policyId);
    }
}
