package com.v3agent.gateway.auth;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * NestJS internal 鉴权上下文客户端(读收口第一步):
 * /api/** 鉴权所需的用户快照与有效权限码全部来自 NestJS 唯一权威,
 * 本网关不再直读 users/permissions/job_level_permissions/user_permissions 表。
 * 权限解析规则因此只存在 NestJS 一份实现(消除 TS/Java 双实现人工同步)。
 * 服务密钥与 /v1 入口共用 gateway.service-key(与 NestJS NESTJS_SERVICE_KEY 同值)。
 *
 * 快照缓存(含降级)统一收在本客户端:
 * - TTL 内直接命中,减少对 NestJS 的每请求回调;
 * - NestJS 不可达时可降级复用已过期快照(stale-on-error),避免 NestJS 抖动打挂管理面;
 * - LRU 上限防缓存膨胀。
 */
@Slf4j
@Component
public class NestAuthClient {

    /** 鉴权快照:NestJS GET /internal/auth/context 响应的投影 */
    public record AuthSnapshot(
            String userId,
            String username,
            String displayName,
            String email,
            String avatar,
            boolean isSuperAdmin,
            Integer status,
            String deptPosition,
            Integer jobLevelId,
            Integer departmentId,
            LocalDateTime lastLoginAt,
            LocalDateTime passwordChangedAt,
            Set<String> permissionCodes) {
    }

    /** 缓存条目:快照 + 写入时刻(用于 TTL 判断) */
    private record CachedSnapshot(AuthSnapshot snapshot, long at) {
    }

    private final RestClient restClient;
    private final String serviceKey;
    private final long cacheTtlMs;
    private final boolean staleOnError;
    private final long staleMaxAgeMs;
    private final int cacheMaxEntries;
    private final ObjectMapper objectMapper = new ObjectMapper();

    /**
     * LRU 快照缓存:accessOrder=true 的 LinkedHashMap 按访问序排列,
     * 驱逐时移除 entrySet 迭代首元素(最久未访问);包装为同步 Map 保证线程安全。
     */
    private final Map<String, CachedSnapshot> cache =
            Collections.synchronizedMap(new LinkedHashMap<>(16, 0.75f, true));

    public NestAuthClient(
            @Value("${nest.base-url:http://localhost:26011}") String baseUrl,
            @Value("${gateway.service-key:}") String serviceKey,
            @Value("${nest.auth-cache-ttl-ms:60000}") long cacheTtlMs,
            @Value("${nest.auth-stale-on-error:true}") boolean staleOnError,
            @Value("${nest.auth-stale-max-age-ms:300000}") long staleMaxAgeMs,
            @Value("${nest.auth-cache-max-entries:10000}") int cacheMaxEntries) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(2_000);
        factory.setReadTimeout(3_000);
        this.restClient = RestClient.builder()
                .baseUrl(baseUrl)
                .requestFactory(factory)
                .build();
        this.serviceKey = serviceKey;
        this.cacheTtlMs = cacheTtlMs;
        this.staleOnError = staleOnError;
        this.staleMaxAgeMs = staleMaxAgeMs;
        this.cacheMaxEntries = cacheMaxEntries;
    }

    /**
     * 拉取用户鉴权快照(带 TTL 缓存与 stale 降级)。
     * 返回 null 的语义 = 按未认证处理(默认拒绝):
     * 用户不存在,或 NestJS 不可达且无可复用的过期快照。
     */
    public AuthSnapshot fetch(String userId) {
        if (serviceKey.isBlank()) {
            log.error("未配置 gateway.service-key,无法调用 NestJS internal 鉴权接口");
            return null;
        }
        long now = System.currentTimeMillis();
        CachedSnapshot cached = cache.get(userId);
        if (cached != null && now - cached.at() < cacheTtlMs) {
            return cached.snapshot();
        }
        try {
            String body = restClient.get()
                    .uri("/internal/auth/context?userId={userId}", userId)
                    .header("X-Service-Key", serviceKey)
                    .retrieve()
                    .body(String.class);
            JsonNode d = objectMapper.readTree(body);
            if (d == null || d.isMissingNode() || !d.hasNonNull("userId")) {
                log.warn("NestJS 鉴权上下文响应异常: userId={}", userId);
                return null;
            }
            Set<String> codes = new HashSet<>();
            for (JsonNode c : d.path("permissionCodes")) {
                codes.add(c.asText());
            }
            AuthSnapshot snapshot = new AuthSnapshot(
                    d.path("userId").asText(),
                    d.path("username").asText(null),
                    d.path("displayName").asText(null),
                    d.path("email").asText(null),
                    d.path("avatar").asText(null),
                    d.path("isSuperAdmin").asBoolean(false),
                    d.hasNonNull("status") ? d.path("status").asInt() : null,
                    d.path("deptPosition").asText(null),
                    d.hasNonNull("jobLevelId") ? d.path("jobLevelId").asInt() : null,
                    d.hasNonNull("departmentId") ? d.path("departmentId").asInt() : null,
                    parseDateTime(d.path("lastLoginAt").asText(null)),
                    parseDateTime(d.path("passwordChangedAt").asText(null)),
                    codes);
            // 写入缓存并按 LRU 驱逐超量条目(迭代序 = 最久未访问在前)
            synchronized (cache) {
                cache.put(userId, new CachedSnapshot(snapshot, now));
                while (cache.size() > cacheMaxEntries) {
                    Iterator<Map.Entry<String, CachedSnapshot>> it =
                            cache.entrySet().iterator();
                    if (!it.hasNext()) {
                        break;
                    }
                    it.next();
                    it.remove();
                }
            }
            return snapshot;
        } catch (HttpClientErrorException.NotFound e) {
            // 用户已被删除:驱逐缓存,按不存在处理(不做 stale 降级)
            cache.remove(userId);
            return null;
        } catch (Exception e) {
            // NestJS 不可达/超时等:按开关降级复用过期快照,避免管理面随之不可用
            log.error("调用 NestJS internal 鉴权接口失败: userId={}, error={}", userId, e.getMessage());
            if (!staleOnError) {
                return null;
            }
            CachedSnapshot stale = cache.get(userId);
            if (stale == null) {
                return null;
            }
            // 陈旧上限:NestJS 长时间宕机时,已禁用/已撤权用户不能无限期通行
            if (now - stale.at() > staleMaxAgeMs) {
                log.error("NestJS 不可达且快照超出最大陈旧时长({}ms),拒绝放行: userId={}, snapshotAgeMs={}",
                        staleMaxAgeMs, userId, now - stale.at());
                return null;
            }
            log.warn("NestJS 不可达,降级使用过期鉴权快照: userId={}, snapshotAgeMs={}",
                    userId, now - stale.at());
            return stale.snapshot();
        }
    }

    /** 权限/用户写操作后由 NestJS 推送调用:清除单用户快照,使变更实时生效 */
    public void evict(String userId) {
        cache.remove(userId);
    }

    /** 全量清除快照缓存(NestJS 侧权限模板/职级权限等影响所有用户的变更) */
    public void evictAll() {
        synchronized (cache) {
            cache.clear();
        }
    }

    /** NestJS 侧 Date 序列化为 ISO-8601 Instant 字符串,转本地时区 */
    private static LocalDateTime parseDateTime(String iso) {
        if (iso == null || iso.isBlank()) {
            return null;
        }
        try {
            return LocalDateTime.ofInstant(Instant.parse(iso), ZoneId.systemDefault());
        } catch (Exception e) {
            return null;
        }
    }
}
