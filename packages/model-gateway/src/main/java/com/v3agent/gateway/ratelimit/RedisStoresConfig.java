package com.v3agent.gateway.ratelimit;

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
}
