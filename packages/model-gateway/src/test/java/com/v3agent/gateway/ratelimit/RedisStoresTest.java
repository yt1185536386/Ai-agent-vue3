package com.v3agent.gateway.ratelimit;

import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * Redis 限流/熔断存储的集成测试(直接打真实 Redis,不起 Spring 容器):
 * 本机 6379 无 Redis 时自动跳过(mvn test 在无 Redis 环境照常通过)。
 * 手动运行: 先启动 Redis 再 mvn test -Dtest=RedisStoresTest
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class RedisStoresTest {

    private RedisRateLimitStore rateStore;
    private RedisCircuitStore circuitStore;
    private String suffix;

    @BeforeAll
    void setup() {
        LettuceConnectionFactory factory = new LettuceConnectionFactory("localhost", 6379);
        factory.afterPropertiesSet();
        try {
            factory.getConnection().ping();
        } catch (Exception e) {
            assumeTrue(false, "本地 Redis 不可用,跳过集成测试: " + e.getMessage());
        }
        rateStore = new RedisRateLimitStore(new StringRedisTemplate(factory));
        circuitStore = new RedisCircuitStore(new StringRedisTemplate(factory));
        suffix = java.util.UUID.randomUUID().toString().substring(0, 8);
    }

    @Test
    void tokenBucket_consumeRefundCycle() {
        String key = "t1:" + suffix;
        assertTrue(rateStore.tryConsume(key, 5, 3), "容量 5 应允许消费 3");
        assertFalse(rateStore.tryConsume(key, 5, 3), "剩余 2 不足以消费 3");
        rateStore.refund(key, 5, 3);
        assertTrue(rateStore.tryConsume(key, 5, 3), "退还后应再次允许消费 3");
    }

    @Test
    void tokenBucket_allowDebt() {
        String key = "t2:" + suffix;
        rateStore.consumeAllowDebt(key, 5, 10);
        assertFalse(rateStore.tryConsume(key, 5, 1), "欠费状态下应拒绝新消费");
    }

    @Test
    void circuit_opensAtThreshold_andHalfOpenRecovers() throws InterruptedException {
        String key = "c1:" + suffix;
        int window = 60, threshold = 50, openSeconds = 1;
        for (int i = 0; i < 4; i++) {
            assertNull(circuitStore.record(key, window, threshold, openSeconds, false), "不足 5 次不应打开");
        }
        Double rate = circuitStore.record(key, window, threshold, openSeconds, true);
        assertNotNull(rate, "第 5 次调用后失败率达标应触发熔断打开");
        assertEquals(80.0, rate, 0.01, "4 失败 / 5 调用 = 80%");
        assertEquals("OPEN", circuitStore.stateOf(key));
        assertFalse(circuitStore.allowRequest(key, openSeconds), "OPEN 状态应拒绝请求");
        Thread.sleep(1200);
        assertTrue(circuitStore.allowRequest(key, openSeconds), "冷却结束应放行试探(HALF_OPEN)");
        assertNull(circuitStore.record(key, window, threshold, openSeconds, true), "试探成功应恢复 CLOSED");
        assertEquals("CLOSED", circuitStore.stateOf(key));
        assertTrue(circuitStore.allowRequest(key, openSeconds));
    }

    @Test
    void circuit_evictPolicy_clearsState() {
        String key = "c2:" + suffix;
        String policyId = key.split(":")[0];
        circuitStore.record(key, 60, 50, 60, false);
        circuitStore.evictPolicy(policyId);
        assertEquals("CLOSED", circuitStore.stateOf(key), "清理后应回到 CLOSED");
    }

    // ===== 降级层(Failover*Store):Redis 故障退本地,恢复后切回 =====

    @Test
    void failover_degradesToLocal_whenRedisThrows_andKeepsLocalState() {
        RateLimitStore broken = brokenRateStore();
        FailoverRateLimitStore fs = new FailoverRateLimitStore(broken, new LocalRateLimitStore(), 300);
        String key = "f1:" + suffix;
        assertTrue(fs.tryConsume(key, 5, 3), "Redis 故障应降级本地并成功消费");
        assertFalse(fs.tryConsume(key, 5, 3), "降级期间沿用同一个本地桶(剩余 2 不足以再消费 3)");
        fs.evictPolicy("f1");
    }

    @Test
    void failover_switchesBackToRedis_afterCooldown() throws InterruptedException {
        final boolean[] broken = {true};
        RateLimitStore flaky = new RateLimitStore() {
            @Override public boolean tryConsume(String k, long cap, long cost) {
                if (broken[0]) throw new RuntimeException("redis down");
                return rateStore.tryConsume(k, cap, cost);
            }
            @Override public void consumeAllowDebt(String k, long cap, long cost) {
                if (broken[0]) throw new RuntimeException("redis down");
                rateStore.consumeAllowDebt(k, cap, cost);
            }
            @Override public void refund(String k, long cap, long amount) {
                if (broken[0]) throw new RuntimeException("redis down");
                rateStore.refund(k, cap, amount);
            }
            @Override public void evictPolicy(String policyId) { rateStore.evictPolicy(policyId); }
        };
        FailoverRateLimitStore fs = new FailoverRateLimitStore(flaky, new LocalRateLimitStore(), 300);
        String key = "f2:" + suffix;
        assertTrue(fs.tryConsume(key, 10, 1), "故障期走本地桶");
        broken[0] = false; // Redis "恢复"
        Thread.sleep(400); // 越过冷却期触发探活
        assertTrue(fs.tryConsume(key, 10, 10),
                "恢复后应切回 Redis:本地桶只剩 9 不够扣 10,只有全新 Redis 桶才放行");
    }

    @Test
    void failoverCircuit_degradesToLocal_whenRedisThrows() {
        CircuitStore broken = new CircuitStore() {
            @Override public boolean allowRequest(String k, int openSeconds) { throw new RuntimeException("redis down"); }
            @Override public Double record(String k, int w, int t, int o, boolean success) { throw new RuntimeException("redis down"); }
            @Override public String stateOf(String k) { throw new RuntimeException("redis down"); }
            @Override public void evictPolicy(String policyId) { throw new RuntimeException("redis down"); }
        };
        FailoverCircuitStore fs = new FailoverCircuitStore(broken, new LocalCircuitStore(), 300);
        String key = "f3:" + suffix;
        Double rate = null;
        for (int i = 0; i < 5; i++) {
            rate = fs.record(key, 60, 50, 60, i == 4); // 前 4 次失败、第 5 次成功 = 80% 失败率
        }
        assertNotNull(rate, "Redis 故障时应在本地窗口推进状态机并触发熔断");
        assertFalse(fs.allowRequest(key, 60), "降级期间本地熔断应生效");
        fs.evictPolicy("f3");
    }

    /** 抛异常的假 Redis 主实现 */
    private RateLimitStore brokenRateStore() {
        return new RateLimitStore() {
            @Override public boolean tryConsume(String k, long cap, long cost) { throw new RuntimeException("redis down"); }
            @Override public void consumeAllowDebt(String k, long cap, long cost) { throw new RuntimeException("redis down"); }
            @Override public void refund(String k, long cap, long amount) { throw new RuntimeException("redis down"); }
            @Override public void evictPolicy(String policyId) { throw new RuntimeException("redis down"); }
        };
    }
}
