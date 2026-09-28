package com.v3agent.gateway.ratelimit;

import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;

import java.util.List;

/**
 * Redis 令牌桶(Lua 原子脚本):多实例部署时各节点共享同一桶,
 * 语义与 LocalRateLimitStore 逐项对齐 —— 滑动补全令牌、允许欠费、退还封顶。
 * 桶结构: HASH {tokens: 剩余令牌(float), last: 上次补给毫秒}。
 * 所有判断+扣减在一段 Lua 内完成,天然原子,无需分布式锁。
 */
@Slf4j
public class RedisRateLimitStore implements RateLimitStore {

    /** 尝试消费: 令牌不足时不动桶并返回 0 */
    private static final String TRY_CONSUME_LUA = """
            local key = KEYS[1]
            local capacity = tonumber(ARGV[1])
            local cost = tonumber(ARGV[2])
            local now = tonumber(ARGV[3])
            local t = redis.call('HGET', key, 'tokens')
            local last = redis.call('HGET', key, 'last')
            if t == false then
              t = capacity; last = now
            else
              t = tonumber(t); last = tonumber(last)
              local refill = (now - last) * (capacity / 60000.0)
              if refill > 0 then
                t = math.min(capacity, t + refill); last = now
              end
            end
            local ok = 0
            if t >= cost then t = t - cost; ok = 1 end
            redis.call('HSET', key, 'tokens', t, 'last', last)
            redis.call('EXPIRE', key, 7200)
            return ok
            """;

    /** 结算补扣: 无条件扣减,允许为负(欠费) */
    private static final String CONSUME_DEBT_LUA = """
            local key = KEYS[1]
            local capacity = tonumber(ARGV[1])
            local cost = tonumber(ARGV[2])
            local now = tonumber(ARGV[3])
            local t = redis.call('HGET', key, 'tokens')
            local last = redis.call('HGET', key, 'last')
            if t == false then
              t = capacity; last = now
            else
              t = tonumber(t); last = tonumber(last)
              local refill = (now - last) * (capacity / 60000.0)
              if refill > 0 then
                t = math.min(capacity, t + refill); last = now
              end
            end
            t = t - cost
            redis.call('HSET', key, 'tokens', t, 'last', last)
            redis.call('EXPIRE', key, 7200)
            return 1
            """;

    /** 退还: 补全后加回并封顶容量 */
    private static final String REFUND_LUA = """
            local key = KEYS[1]
            local capacity = tonumber(ARGV[1])
            local amount = tonumber(ARGV[2])
            local now = tonumber(ARGV[3])
            local t = redis.call('HGET', key, 'tokens')
            local last = redis.call('HGET', key, 'last')
            if t == false then
              t = capacity; last = now
            else
              t = tonumber(t); last = tonumber(last)
              local refill = (now - last) * (capacity / 60000.0)
              if refill > 0 then
                t = math.min(capacity, t + refill); last = now
              end
            end
            t = math.min(capacity, t + amount)
            redis.call('HSET', key, 'tokens', t, 'last', last)
            redis.call('EXPIRE', key, 7200)
            return 1
            """;

    private final StringRedisTemplate redis;
    private final DefaultRedisScript<Long> tryConsumeScript;
    private final DefaultRedisScript<Long> consumeDebtScript;
    private final DefaultRedisScript<Long> refundScript;

    public RedisRateLimitStore(StringRedisTemplate redis) {
        this.redis = redis;
        this.tryConsumeScript = new DefaultRedisScript<>(TRY_CONSUME_LUA, Long.class);
        this.consumeDebtScript = new DefaultRedisScript<>(CONSUME_DEBT_LUA, Long.class);
        this.refundScript = new DefaultRedisScript<>(REFUND_LUA, Long.class);
    }

    private String key(String bucketKey) {
        return "rl:" + bucketKey;
    }

    @Override
    public boolean tryConsume(String bucketKey, long capacityPerMinute, long cost) {
        Long ok = redis.execute(tryConsumeScript, List.of(key(bucketKey)),
                String.valueOf(capacityPerMinute), String.valueOf(cost), String.valueOf(System.currentTimeMillis()));
        return ok != null && ok == 1L;
    }

    @Override
    public void consumeAllowDebt(String bucketKey, long capacityPerMinute, long cost) {
        redis.execute(consumeDebtScript, List.of(key(bucketKey)),
                String.valueOf(capacityPerMinute), String.valueOf(cost), String.valueOf(System.currentTimeMillis()));
    }

    @Override
    public void refund(String bucketKey, long capacityPerMinute, long amount) {
        redis.execute(refundScript, List.of(key(bucketKey)),
                String.valueOf(capacityPerMinute), String.valueOf(amount), String.valueOf(System.currentTimeMillis()));
    }

    @Override
    public void evictPolicy(String policyId) {
        // 桶数量 = 策略数 × 维度 × 目标数,量级小,KEYS 足够;策略删除本身是低频管理操作
        var keys = redis.keys("rl:" + policyId + ":*");
        if (keys != null && !keys.isEmpty()) {
            redis.delete(keys);
            log.info("已清理策略 {} 的 Redis 限流桶 {} 个", policyId, keys.size());
        }
    }
}
