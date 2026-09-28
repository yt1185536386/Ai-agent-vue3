package com.v3agent.gateway.ratelimit;

import com.v3agent.gateway.alert.CircuitOpenEvent;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

/**
 * 熔断器: 按 (策略id + 渠道id) 维度统计滑动窗口内失败率。
 * CLOSED -> (失败率超阈值) OPEN -> (冷却结束) HALF_OPEN -> (试探成功) CLOSED
 * 进入 OPEN 时发布 CircuitOpenEvent,供告警模块生成告警记录。
 * H1 Redis 化: 窗口与状态机委托给 CircuitStore —— 进程内存(默认,单实例)
 * 或 Redis(Lua 原子推进,多实例共享,HALF_OPEN 单探针为全局语义),
 * 由 gateway.redis.enabled 切换,本类公开 API 与调用方零改动。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class CircuitBreaker {

    private final ApplicationEventPublisher eventPublisher;
    private final CircuitStore store;

    private String key(PolicyEntity policy, String channelId) {
        return policy.getId() + ":" + (channelId == null ? "" : channelId);
    }

    private int windowSeconds(PolicyEntity policy) {
        return policy.getWindowSeconds() == null ? 60 : policy.getWindowSeconds();
    }

    private int threshold(PolicyEntity policy) {
        return policy.getFailureRateThreshold() == null ? 50 : policy.getFailureRateThreshold();
    }

    private int openSeconds(PolicyEntity policy) {
        return policy.getOpenSeconds() == null ? 60 : policy.getOpenSeconds();
    }

    /** 熔断中返回 false(供调度层跳过该渠道而不报错) */
    public boolean isOpen(PolicyEntity policy, String channelId) {
        return !store.allowRequest(key(policy, channelId), openSeconds(policy));
    }

    public void recordSuccess(PolicyEntity policy, String channelId) {
        Double rate = store.record(key(policy, channelId), windowSeconds(policy),
                threshold(policy), openSeconds(policy), true);
        if (rate != null) {
            log.warn("熔断打开: policy={} failureRate={}%", policy.getName(), String.format("%.1f", rate));
            eventPublisher.publishEvent(
                    new CircuitOpenEvent(this, policy.getId(), policy.getName(), channelId, rate));
        }
    }

    public void recordFailure(PolicyEntity policy, String channelId) {
        Double rate = store.record(key(policy, channelId), windowSeconds(policy),
                threshold(policy), openSeconds(policy), false);
        if (rate != null) {
            log.warn("熔断打开: policy={} failureRate={}%", policy.getName(), String.format("%.1f", rate));
            eventPublisher.publishEvent(
                    new CircuitOpenEvent(this, policy.getId(), policy.getName(), channelId, rate));
        }
    }

    public String stateOf(PolicyEntity policy, String channelId) {
        return store.stateOf(key(policy, channelId));
    }

    public void evict(String policyId) {
        store.evictPolicy(policyId);
    }
}
