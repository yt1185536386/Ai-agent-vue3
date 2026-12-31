package com.v3agent.gateway.ratelimit;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;

/**
 * H1 Redis 化装配:gateway.redis.enabled=true 时限流/熔断状态走 Redis
 * (多实例共享,水平扩容的前提),Redis 故障时自动降级到进程内存实现;
 * 缺省 false 纯进程内存,行为与改造前完全一致,开发环境零新增依赖。
 */
@Configuration
public class RedisStoresConfig {

    @Bean
    @ConditionalOnProperty(name = "gateway.redis.enabled", havingValue = "true")
    public RateLimitStore redisRateLimitStore(RedisConnectionFactory factory) {
        // Redis 主实现外再包一层本地兜底:Redis 宕机时限流不阻塞业务,
        // 降级为单实例内存语义,30s 冷却探活恢复(见 FailoverRateLimitStore)
        return new FailoverRateLimitStore(
                new RedisRateLimitStore(new StringRedisTemplate(factory)),
                new LocalRateLimitStore());
    }

    @Bean
    @ConditionalOnProperty(name = "gateway.redis.enabled", havingValue = "true")
    public CircuitStore redisCircuitStore(RedisConnectionFactory factory) {
        return new FailoverCircuitStore(
                new RedisCircuitStore(new StringRedisTemplate(factory)),
                new LocalCircuitStore());
    }

    @Bean
    @ConditionalOnProperty(name = "gateway.redis.enabled", havingValue = "false", matchIfMissing = true)
    public RateLimitStore localRateLimitStore() {
        return new LocalRateLimitStore();
    }

    @Bean
    @ConditionalOnProperty(name = "gateway.redis.enabled", havingValue = "false", matchIfMissing = true)
    public CircuitStore localCircuitStore() {
        return new LocalCircuitStore();
    }

    // ---- 日配额计数(同样按 redis.enabled 切换单/多实例语义) ----

    @Bean
    @ConditionalOnProperty(name = "gateway.redis.enabled", havingValue = "true")
    public QuotaStore redisQuotaStore(RedisConnectionFactory factory) {
        return new RedisQuotaStore(new StringRedisTemplate(factory));
    }

    @Bean
    @ConditionalOnProperty(name = "gateway.redis.enabled", havingValue = "false", matchIfMissing = true)
    public QuotaStore localQuotaStore() {
        return new LocalQuotaStore();
    }

    /** 用户级日 token 预算(存储按上方 QuotaStore 装配,单/多实例透明) */
    @Bean
    public DailyQuota dailyQuota(QuotaStore quotaStore,
                                 @Value("${gateway.quota.daily-tokens-per-user:0}") long limit) {
        return new DailyQuota(limit, quotaStore);
    }
}
