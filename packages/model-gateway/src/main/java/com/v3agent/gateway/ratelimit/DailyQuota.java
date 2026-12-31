package com.v3agent.gateway.ratelimit;

import com.v3agent.gateway.common.BizException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;

import java.time.LocalDate;

/**
 * 用户级日 token 预算(固定窗口,按自然日重置)。
 * 与 QPM/TPM 分钟级限流互补:TPM 防瞬时冲高,本组件防单日累计失控
 * (如 Agent 循环异常反复调用、账号被盗用后持续消耗)。
 * gateway.quota.daily-tokens-per-user > 0 时启用,默认 0 关闭。
 *
 * 多实例:计数委托 QuotaStore(gateway.redis.enabled=true 走 Redis 共享,
 * 缺省进程内存单实例)。存储故障时 fail-open(配额是成本控制不是鉴权,
 * 宁可放行也不阻塞业务),错误记日志。
 */
@Slf4j
public class DailyQuota {

    private final long limit;
    private final QuotaStore store;

    public DailyQuota(@Value("${gateway.quota.daily-tokens-per-user:0}") long limit,
                      QuotaStore store) {
        this.limit = limit;
        this.store = store;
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
        long used;
        try {
            used = store.get(key(userId));
        } catch (Exception e) {
            log.error("日配额读取失败,本次放行(fail-open): {}", e.getMessage());
            return;
        }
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
        try {
            store.addAndGet(key(userId), tokens);
        } catch (Exception e) {
            log.error("日配额记账失败(fail-open,不影响本次调用): {}", e.getMessage());
        }
    }

    /** 查询某用户当日已用量(管理端展示/调试用);存储故障返回 -1 */
    public long usedToday(String userId) {
        try {
            return store.get(key(userId));
        } catch (Exception e) {
            return -1;
        }
    }
}
