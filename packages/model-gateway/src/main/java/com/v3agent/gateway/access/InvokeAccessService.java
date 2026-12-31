package com.v3agent.gateway.access;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.v3agent.gateway.auth.CurrentUser;
import com.v3agent.gateway.common.BizException;
import com.v3agent.gateway.ratelimit.DailyQuota;
import com.v3agent.gateway.ratelimit.PolicyEntity;
import com.v3agent.gateway.ratelimit.PolicyService;
import com.v3agent.gateway.ratelimit.RateLimiter;
import com.v3agent.gateway.repo.ChannelEntity;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/**
 * 接入层:校验内部调用参数,执行全局/用户/渠道限流与用户日配额检查。
 * 不解析厂商协议,也不参与模型渠道选择。
 */
@Service
@RequiredArgsConstructor
public class InvokeAccessService {

    private final PolicyService policyService;
    private final RateLimiter rateLimiter;
    private final DailyQuota dailyQuota;

    /** 模型调用入口只执行一次全局和用户维度检查,避免 Fallback 重复扣 QPM。 */
    public String check(CurrentUser user, ObjectNode payload) {
        String model = payload.path("model").asText("");
        if (model.isBlank()) {
            throw BizException.badRequest("请求体缺少 model 字段");
        }
        dailyQuota.check(user.userId());
        for (PolicyEntity policy : policyService.rateLimitPolicies()) {
            switch (policy.getTargetType()) {
                case PolicyEntity.TARGET_GLOBAL -> rateLimiter.acquireOrThrow(policy, null);
                case PolicyEntity.TARGET_USER -> {
                    if (policy.getTargetKey() == null || policy.getTargetKey().equals(user.username())) {
                        rateLimiter.acquireOrThrow(policy, user.username());
                    }
                }
                default -> { /* 渠道维度必须等路由选出端点后判定 */ }
            }
        }
        return model;
    }

    /** 每次实际上游尝试执行一次渠道限流。 */
    public void checkChannel(ChannelEntity channel) {
        for (PolicyEntity policy : policyService.rateLimitPolicies()) {
            if (PolicyEntity.TARGET_CHANNEL.equals(policy.getTargetType())
                    && (policy.getTargetKey() == null || policy.getTargetKey().equals(channel.getId()))) {
                rateLimiter.acquireOrThrow(policy, channel.getId());
            }
        }
    }
}
