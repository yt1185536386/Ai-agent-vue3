package com.v3agent.gateway.auth;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.HashSet;
import java.util.Set;

/**
 * NestJS internal 鉴权上下文客户端(读收口第一步):
 * /api/** 鉴权所需的用户快照与有效权限码全部来自 NestJS 唯一权威,
 * 本网关不再直读 users/permissions/job_level_permissions/user_permissions 表。
 * 权限解析规则因此只存在 NestJS 一份实现(消除 TS/Java 双实现人工同步)。
 * 服务密钥与 /v1 入口共用 gateway.service-key(与 NestJS NESTJS_SERVICE_KEY 同值)。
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
            Set<String> permissionCodes) {
    }

    private final RestClient restClient;
    private final String serviceKey;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public NestAuthClient(
            @Value("${nest.base-url:http://localhost:26011}") String baseUrl,
            @Value("${gateway.service-key:}") String serviceKey) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(2_000);
        factory.setReadTimeout(3_000);
        this.restClient = RestClient.builder()
                .baseUrl(baseUrl)
                .requestFactory(factory)
                .build();
        this.serviceKey = serviceKey;
    }

    /**
     * 拉取用户鉴权快照;NestJS 不可达/用户不存在返回 null,
     * 调用方按未认证处理(默认拒绝,快速失败)。
     */
    public AuthSnapshot fetch(String userId) {
        if (serviceKey.isBlank()) {
            log.error("未配置 gateway.service-key,无法调用 NestJS internal 鉴权接口");
            return null;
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
            return new AuthSnapshot(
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
                    codes);
        } catch (org.springframework.web.client.HttpClientErrorException.NotFound e) {
            // 用户已被删除:按不存在处理
            return null;
        } catch (Exception e) {
            log.error("调用 NestJS internal 鉴权接口失败: userId={}, error={}", userId, e.getMessage());
            return null;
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
