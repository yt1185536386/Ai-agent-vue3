package com.v3agent.gateway.ratelimit;

import com.v3agent.gateway.common.BizException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.time.LocalDate;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 用户级日 token 预算(进程内存固定窗口,按自然日重置)。
 * 与 QPM/TPM 分钟级限流互补:TPM 防瞬时冲高,本组件防单日累计失控
 * (如 Agent 循环异常反复调用、账号被盗用后持续消耗)。
 * gateway.quota.daily-tokens-per-user > 0 时启用,默认 0 关闭。
 * 注意:多实例部署时各实例独立计数(不共享);需要精确共享时应迁 Redis
 * (与 RateLimitStore 的 H1 Redis 化同思路)。
 */
@Slf4j
@Component
public class DailyQuota {

    private final long limit;

    /** key: yyyy-MM-dd|userId → 当日已用 token(只增,跨天自然换 key) */
    private final Map<String, AtomicLong> usage = new ConcurrentHashMap<>();

    public DailyQuota(@Value("${gateway.quota.daily-tokens-per-user:0}") long limit) {
        this.limit = limit;
    }

    public boolean enabled() {
        return limit > 0;
    }

    private String key(String userId) {
        return LocalDate.now() + "|" + userId;
    }

    /** 调用前检查:已超当日预算直接 429(不预扣,按实际发生后记账,记账见 record) */
    public void check(String userId) {
        if (!enabled()) {
            return;
        }
        long used = usage.getOrDefault(key(userId), new AtomicLong(0)).get();
        if (used >= limit) {
            throw BizException.rateLimited(
                    "已超出当日 token 预算上限(" + limit + "),请明日再试或联系管理员调整配额");
        }
    }

    /** 调用完成后按实际用量记账(上游已接受的请求失败也计入——token 已真实消耗) */
    public void record(String userId, long tokens) {
        if (!enabled() || tokens <= 0) {
            return;
        }
        usage.computeIfAbsent(key(userId), k -> new AtomicLong()).addAndGet(tokens);
        // 防内存膨胀:条目过多时清掉非本日的历史 key
        if (usage.size() > 10_000) {
            String today = LocalDate.now().toString();
            usage.keySet().removeIf(k -> !k.startsWith(today));
        }
    }

    /** 查询某用户当日已用量(管理端展示/调试用) */
    public long usedToday(String userId) {
        return usage.getOrDefault(key(userId), new AtomicLong(0)).get();
    }
}
