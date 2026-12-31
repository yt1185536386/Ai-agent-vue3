package com.v3agent.gateway.metering;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.v3agent.gateway.adapter.TokenUsage;
import com.v3agent.gateway.auth.CurrentUser;
import com.v3agent.gateway.common.BizException;
import com.v3agent.gateway.invoke.InvokeLogEntity;
import com.v3agent.gateway.invoke.InvokeLogRepository;
import com.v3agent.gateway.ratelimit.DailyQuota;
import com.v3agent.gateway.ratelimit.PolicyEntity;
import com.v3agent.gateway.ratelimit.PolicyService;
import com.v3agent.gateway.ratelimit.RateLimiter;
import com.v3agent.gateway.repo.ChannelEntity;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * 横切计量组件:TPM 两段式预扣/结算、用户日配额、成本快照与调用日志。
 * 适配层提供统一 usage,路由层不接触计量细节。
 */
@Component
public class InvocationMetering {

    private final RateLimiter rateLimiter;
    private final PolicyService policyService;
    private final DailyQuota dailyQuota;
    private final InvokeLogRepository logRepository;

    public InvocationMetering(RateLimiter rateLimiter,
                              PolicyService policyService,
                              DailyQuota dailyQuota,
                              InvokeLogRepository logRepository) {
        this.rateLimiter = rateLimiter;
        this.policyService = policyService;
        this.dailyQuota = dailyQuota;
        this.logRepository = logRepository;
    }

    public InvokeLogEntity newLog(CurrentUser user, ChannelEntity channel, String model) {
        InvokeLogEntity logRow = new InvokeLogEntity();
        logRow.setUserId(user.userId());
        logRow.setUsername(user.username());
        logRow.setChannelId(channel.getId());
        logRow.setChannelName(channel.getName());
        logRow.setModel(model);
        logRow.setRequestId(org.slf4j.MDC.get("requestId"));
        return logRow;
    }

    /** 内部路由元数据只落日志,不得透传给外部模型。 */
    public void captureRoute(ObjectNode body, InvokeLogEntity logRow) {
        JsonNode route = body.remove("_route");
        if (route == null || !route.isObject()) {
            return;
        }
        logRow.setRouteMode(truncate(route.path("mode").asText(null), 16));
        logRow.setRouteChain(truncate(route.path("chain").asText(null), 16));
        logRow.setRouteLayer(truncate(route.path("layer").asText(null), 16));
        logRow.setRouteReason(truncate(route.path("reason").asText(null), 200));
    }

    public Reservation reserve(ChannelEntity channel, CurrentUser user, long estimatedTokens) {
        Reservation reservation = new Reservation(Math.max(estimatedTokens, 0));
        if (estimatedTokens <= 0) {
            return reservation;
        }
        for (PolicyEntity policy : policyService.rateLimitPolicies()) {
            if (policy.getTpm() == null || policy.getTpm() <= 0 || !matchesTpmTarget(policy, channel, user)) {
                continue;
            }
            String targetKey = tpmTargetKey(policy, channel, user);
            try {
                rateLimiter.acquireTpmOrThrow(policy, targetKey, estimatedTokens);
            } catch (BizException e) {
                release(reservation);
                throw e;
            }
            reservation.entries.add(new ReservationEntry(policy, targetKey));
        }
        return reservation;
    }

    /** 成功或上游已产出后按真实用量结算;客户端断开也保留已产生的成本。 */
    public void recordUsage(InvokeLogEntity logRow, Reservation reservation, ChannelEntity channel,
                            CurrentUser user, TokenUsage usage, boolean success) {
        logRow.setPromptTokens(usage.promptTokens());
        logRow.setCompletionTokens(usage.completionTokens());
        logRow.setTotalTokens(usage.totalTokens());
        logRow.setStatus(success ? 1 : 0);
        applyCost(logRow, channel);
        settle(reservation, usage.totalTokens());
        dailyQuota.record(user.userId(), usage.totalTokens());
    }

    public void release(Reservation reservation) {
        if (reservation == null || reservation.completed) {
            return;
        }
        for (ReservationEntry entry : reservation.entries) {
            rateLimiter.refundTpm(entry.policy(), entry.targetKey(), reservation.reserved);
        }
        reservation.completed = true;
    }

    private void settle(Reservation reservation, long actualTokens) {
        if (reservation == null || reservation.completed) {
            return;
        }
        for (ReservationEntry entry : reservation.entries) {
            if (actualTokens < reservation.reserved) {
                rateLimiter.refundTpm(entry.policy(), entry.targetKey(), reservation.reserved - actualTokens);
            } else if (actualTokens > reservation.reserved) {
                rateLimiter.consumeTpmAllowDebt(entry.policy(), entry.targetKey(), actualTokens - reservation.reserved);
            }
        }
        reservation.completed = true;
    }

    public void saveLog(InvokeLogEntity logRow, long start) {
        logRow.setDurationMs(System.currentTimeMillis() - start);
        logRow.setCreatedAt(LocalDateTime.now());
        logRepository.save(logRow);
    }

    public long estimateChatRequest(ObjectNode body) {
        long prompt = estimateTokens(body.path("messages").toString());
        long maxOut = 4096;
        if (body.path("max_tokens").isNumber()) {
            maxOut = body.path("max_tokens").asLong();
        } else if (body.path("max_completion_tokens").isNumber()) {
            maxOut = body.path("max_completion_tokens").asLong();
        }
        return prompt + maxOut;
    }

    /** 粗略估算:英文约 4 字符/token,中文按 1.5 字符/token 折算。 */
    public int estimateTokens(String text) {
        if (text == null || text.isEmpty()) {
            return 0;
        }
        long cjk = text.codePoints().filter(c -> c > 0x2E7F).count();
        return (int) Math.ceil(cjk / 1.5 + (text.length() - cjk) / 4.0);
    }

    private void applyCost(InvokeLogEntity logRow, ChannelEntity channel) {
        BigDecimal in = channel.getPriceInputPerMillion() == null
                ? BigDecimal.ZERO : channel.getPriceInputPerMillion();
        BigDecimal out = channel.getPriceOutputPerMillion() == null
                ? BigDecimal.ZERO : channel.getPriceOutputPerMillion();
        logRow.setCost(in.multiply(BigDecimal.valueOf(logRow.getPromptTokens()))
                .add(out.multiply(BigDecimal.valueOf(logRow.getCompletionTokens())))
                .divide(BigDecimal.valueOf(1_000_000), 6, RoundingMode.HALF_UP));
    }

    private boolean matchesTpmTarget(PolicyEntity policy, ChannelEntity channel, CurrentUser user) {
        return switch (policy.getTargetType()) {
            case PolicyEntity.TARGET_USER ->
                    policy.getTargetKey() == null || policy.getTargetKey().equals(user.username());
            case PolicyEntity.TARGET_CHANNEL ->
                    policy.getTargetKey() == null || policy.getTargetKey().equals(channel.getId());
            default -> true;
        };
    }

    private String tpmTargetKey(PolicyEntity policy, ChannelEntity channel, CurrentUser user) {
        return switch (policy.getTargetType()) {
            case PolicyEntity.TARGET_USER -> user.username();
            case PolicyEntity.TARGET_CHANNEL -> channel.getId();
            default -> null;
        };
    }

    private record ReservationEntry(PolicyEntity policy, String targetKey) {}

    /** 一次上游尝试的 TPM 预扣凭证,结算与退还均幂等。 */
    public static final class Reservation {
        private final List<ReservationEntry> entries = new ArrayList<>();
        private final long reserved;
        private boolean completed;

        private Reservation(long reserved) {
            this.reserved = reserved;
        }
    }

    private static String truncate(String value, int max) {
        return value == null ? null : value.substring(0, Math.min(max, value.length()));
    }

    private static final Pattern API_KEY_PARAM =
            Pattern.compile("([?&]api-key=)[^&\\s]+", Pattern.CASE_INSENSITIVE);

    /** query 认证渠道的 api-key 可能进入异常信息,入库前必须脱敏。 */
    public String maskError(String value) {
        if (value == null) {
            return null;
        }
        return truncate(API_KEY_PARAM.matcher(value).replaceAll("$1***"), 2000);
    }
}
