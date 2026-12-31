package com.v3agent.gateway.routing;

import com.v3agent.gateway.adapter.ProviderAdapterRegistry;
import com.v3agent.gateway.common.BizException;
import com.v3agent.gateway.ratelimit.CircuitBreaker;
import com.v3agent.gateway.ratelimit.PolicyEntity;
import com.v3agent.gateway.ratelimit.PolicyService;
import com.v3agent.gateway.repo.ChannelEntity;
import com.v3agent.gateway.repo.ChannelService;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 路由层:把逻辑模型解析为有序候选端点,按显式渠道、渠道优先级和熔断状态筛选。
 * 只负责"发给谁",不构造厂商请求,也不直接执行 HTTP 调用。
 */
@Component
public class ModelRouter {

    private final ChannelService channelService;
    private final PolicyService policyService;
    private final CircuitBreaker circuitBreaker;
    private final ProviderAdapterRegistry adapterRegistry;
    private final boolean fallbackEnabled;
    private final int fallbackMaxAttempts;

    public ModelRouter(ChannelService channelService,
                       PolicyService policyService,
                       CircuitBreaker circuitBreaker,
                       ProviderAdapterRegistry adapterRegistry,
                       @Value("${gateway.invoke.fallback-enabled:true}") boolean fallbackEnabled,
                       @Value("${gateway.invoke.fallback-max-attempts:2}") int fallbackMaxAttempts) {
        this.channelService = channelService;
        this.policyService = policyService;
        this.circuitBreaker = circuitBreaker;
        this.adapterRegistry = adapterRegistry;
        this.fallbackEnabled = fallbackEnabled;
        this.fallbackMaxAttempts = Math.max(1, fallbackMaxAttempts);
    }

    /**
     * 显式指定渠道时以它为首选;仅在开启 Fallback 后追加同模型的其他渠道。
     * 按渠道 id 去重,保持"显式渠道 > channels.priority"的既有顺序。
     */
    public List<ModelEndpoint> selectCandidates(String model, String channelKey) {
        List<ChannelEntity> configured = new ArrayList<>();
        if (channelKey != null && !channelKey.isBlank()) {
            configured.add(channelService.findEnabledByKey(channelKey));
            if (fallbackEnabled) {
                configured.addAll(channelService.findForModel(model));
            }
        } else {
            configured.addAll(channelService.findForModel(model));
        }
        if (configured.isEmpty()) {
            throw BizException.notFound("没有可用渠道支持模型[" + model + "]");
        }

        Map<String, ChannelEntity> unique = new LinkedHashMap<>();
        for (ChannelEntity candidate : configured) {
            unique.putIfAbsent(candidate.getId(), candidate);
        }
        List<ModelEndpoint> available = unique.values().stream()
                .peek(adapterRegistry::require)
                .filter(c -> !isCircuitOpen(c))
                .map(c -> new ModelEndpoint(c, model))
                .toList();
        if (available.isEmpty()) {
            throw BizException.circuitOpen("支持模型[" + model + "]的渠道均已熔断,请稍后重试");
        }
        int limit = fallbackEnabled ? Math.min(fallbackMaxAttempts, available.size()) : 1;
        return available.subList(0, limit);
    }

    /** 把一次真实调用的结果反馈给路由健康状态;只有可重试故障才记为熔断失败。 */
    public void recordOutcome(ChannelEntity channel, boolean success) {
        for (PolicyEntity policy : policyService.circuitBreakerPolicies()) {
            if (PolicyEntity.TARGET_CHANNEL.equals(policy.getTargetType())
                    && policy.getTargetKey() != null && !policy.getTargetKey().equals(channel.getId())) {
                continue;
            }
            if (success) {
                circuitBreaker.recordSuccess(policy, channel.getId());
            } else {
                circuitBreaker.recordFailure(policy, channel.getId());
            }
        }
    }

    private boolean isCircuitOpen(ChannelEntity channel) {
        for (PolicyEntity policy : policyService.circuitBreakerPolicies()) {
            if (PolicyEntity.TARGET_CHANNEL.equals(policy.getTargetType())
                    && policy.getTargetKey() != null && !policy.getTargetKey().equals(channel.getId())) {
                continue;
            }
            if (circuitBreaker.isOpen(policy, channel.getId())) {
                return true;
            }
        }
        return false;
    }
}
