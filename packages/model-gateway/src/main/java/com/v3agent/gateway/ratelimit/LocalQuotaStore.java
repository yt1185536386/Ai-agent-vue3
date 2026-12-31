package com.v3agent.gateway.ratelimit;

import java.time.LocalDate;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

/** 日配额计数:进程内存实现(单实例默认,零依赖) */
public class LocalQuotaStore implements QuotaStore {

    /** key: yyyy-MM-dd|userId → 当日已用 token(只增,跨天自然换 key) */
    private final Map<String, AtomicLong> usage = new ConcurrentHashMap<>();

    @Override
    public long addAndGet(String key, long delta) {
        long v = usage.computeIfAbsent(key, k -> new AtomicLong()).addAndGet(delta);
        // 防内存膨胀:条目过多时清掉非本日的历史 key
        if (usage.size() > 10_000) {
            String today = LocalDate.now().toString();
            usage.keySet().removeIf(k -> !k.startsWith(today));
        }
        return v;
    }

    @Override
    public long get(String key) {
        return usage.getOrDefault(key, new AtomicLong(0)).get();
    }
}
