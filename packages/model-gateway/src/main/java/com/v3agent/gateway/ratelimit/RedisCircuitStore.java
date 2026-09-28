package com.v3agent.gateway.ratelimit;

import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.data.redis.core.script.RedisScript;

import java.util.List;
import java.util.UUID;

/**
 * Redis 熔断状态机:多实例共享同一份状态,单探针(HALF_OPEN)为跨实例全局语义。
 * 结构:HASH {state, openUntil} + 两个 ZSET(全部调用 / 仅失败,score=毫秒时间戳)。
 * record 在一段 Lua 内完成 状态推进 + 窗口修剪 + 失败率统计 + 可能的熔断打开,
 * 并发下同一 key 天然串行,无需锁。
 * 与本地版的一处刻意差异:HALF_OPEN 试探成功后清空窗口重新计数
 * (本地版保留旧窗口失败记录,成功后仍可能因残留失败率再次打开——视为原实现的边界缺陷,不在 Redis 版复刻)。
 */
@Slf4j
public class RedisCircuitStore implements CircuitStore {

    /** 放行判定: OPEN 且冷却未结束拒绝;冷却结束原子切换 HALF_OPEN 并放行本次试探 */
    private static final String ALLOW_LUA = """
            local key = KEYS[1]
            local now = tonumber(ARGV[1])
            local st = redis.call('HGET', key, 'state')
            if st == false then return 1 end
            st = tostring(st)
            if st == 'OPEN' then
              local openUntil = tonumber(redis.call('HGET', key, 'openUntil') or '0')
              if now < openUntil then return 0 end
              redis.call('HSET', key, 'state', 'HALF_OPEN')
            end
            return 1
            """;

    /**
     * 记录并推进: 返回 {opened(0/1), ratePercentx10}
     * HALF_OPEN 成功 → CLOSED + 清窗口;HALF_OPEN 失败 → OPEN。
     * CLOSED 下 ≥5 次调用且失败率 ≥ 阈值 → OPEN。
     */
    private static final String RECORD_LUA = """
            local hkey = KEYS[1]
            local callsKey = KEYS[2]
            local failsKey = KEYS[3]
            local windowSeconds = tonumber(ARGV[1])
            local threshold = tonumber(ARGV[2])
            local openSeconds = tonumber(ARGV[3])
            local now = tonumber(ARGV[4])
            local success = tonumber(ARGV[5])
            local member = ARGV[6]
            local opened = 0
            local rate = 0
            local st = tostring(redis.call('HGET', hkey, 'state') or 'CLOSED')
            if st == 'HALF_OPEN' then
              if success == 1 then
                redis.call('HSET', hkey, 'state', 'CLOSED')
                redis.call('DEL', callsKey, failsKey)
              else
                redis.call('HSET', hkey, 'state', 'OPEN', 'openUntil', now + openSeconds * 1000)
                opened = 1
              end
            end
            redis.call('ZADD', callsKey, now, member)
            if success == 0 then
              redis.call('ZADD', failsKey, now, member)
            end
            local cutoff = now - windowSeconds * 1000
            redis.call('ZREMRANGEBYSCORE', callsKey, '-inf', cutoff)
            redis.call('ZREMRANGEBYSCORE', failsKey, '-inf', cutoff)
            local ttl = math.max(windowSeconds * 4, 600)
            redis.call('EXPIRE', hkey, ttl)
            redis.call('EXPIRE', callsKey, ttl)
            redis.call('EXPIRE', failsKey, ttl)
            if opened == 0 and st == 'CLOSED' then
              local total = redis.call('ZCARD', callsKey)
              if total >= 5 then
                local failures = redis.call('ZCARD', failsKey)
                rate = failures * 1000 / total
                if rate >= threshold * 10 then
                  redis.call('HSET', hkey, 'state', 'OPEN', 'openUntil', now + openSeconds * 1000)
                  opened = 1
                end
              end
            end
            return {opened, math.floor(rate)}
            """;

    private final StringRedisTemplate redis;
    private final RedisScript<Long> allowScript;
    @SuppressWarnings("rawtypes")
    private final RedisScript<List> recordScript;

    public RedisCircuitStore(StringRedisTemplate redis) {
        this.redis = redis;
        this.allowScript = new DefaultRedisScript<>(ALLOW_LUA, Long.class);
        this.recordScript = new DefaultRedisScript<>(RECORD_LUA, List.class);
    }

    private String hashKey(String bucketKey) {
        return "cb:" + bucketKey;
    }

    @Override
    public boolean allowRequest(String bucketKey, int openSeconds) {
        Long ok = redis.execute(allowScript, List.of(hashKey(bucketKey)),
                String.valueOf(System.currentTimeMillis()));
        return ok != null && ok == 1L;
    }

    @Override
    public Double record(String bucketKey, int windowSeconds, int failureRateThreshold, int openSeconds, boolean success) {
        @SuppressWarnings("unchecked")
        List<Object> r = (List<Object>) redis.execute(recordScript,
                List.of(hashKey(bucketKey), hashKey(bucketKey) + ":calls", hashKey(bucketKey) + ":fails"),
                String.valueOf(windowSeconds), String.valueOf(failureRateThreshold), String.valueOf(openSeconds),
                String.valueOf(System.currentTimeMillis()), success ? "1" : "0", UUID.randomUUID().toString());
        if (r == null || r.size() < 2 || r.get(0) == null || ((Number) r.get(0)).longValue() != 1L) {
            return null;
        }
        return (r.get(1) == null ? 0 : ((Number) r.get(1)).longValue()) / 10.0;
    }

    @Override
    public String stateOf(String bucketKey) {
        String st = redis.opsForHash().get(hashKey(bucketKey), "state") == null
                ? null
                : String.valueOf(redis.opsForHash().get(hashKey(bucketKey), "state"));
        if (st == null) {
            return "CLOSED";
        }
        if ("OPEN".equals(st)) {
            String openUntil = String.valueOf(redis.opsForHash().get(hashKey(bucketKey), "openUntil"));
            try {
                if (System.currentTimeMillis() >= Long.parseLong(openUntil)) {
                    return "HALF_OPEN";
                }
            } catch (NumberFormatException ignored) {
                return "HALF_OPEN";
            }
        }
        return st;
    }

    @Override
    public void evictPolicy(String policyId) {
        var keys = redis.keys("cb:" + policyId + ":*");
        if (keys != null && !keys.isEmpty()) {
            redis.delete(keys);
            log.info("已清理策略 {} 的 Redis 熔断状态 {} 组", policyId, keys.size());
        }
    }
}
