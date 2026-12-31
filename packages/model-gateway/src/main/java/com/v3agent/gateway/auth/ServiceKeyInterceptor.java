package com.v3agent.gateway.auth;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Set;

/**
 * 内部服务鉴权拦截器(/v1/** OpenAI 兼容入口):
 * 校验 X-Service-Key(服务密钥分级: gateway.accepted-service-keys 为
 * {"ai-service":"K1","nestjs":"K2"} 映射,每个调用方持独立密钥,
 * 泄露一把只暴露该服务的调用面;未配置时回退 gateway.service-key 单密钥),
 * 用户身份由调用方经 X-User-Id / X-Username 透传,仅作限流/计量维度,
 * 本网关不再对用户做权限判断(用户权限权威在 NestJS 业务网关)。
 */
@Component
public class ServiceKeyInterceptor implements HandlerInterceptor {

    private final String serviceKey;
    private final java.util.Map<String, String> acceptedKeys;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public ServiceKeyInterceptor(@Value("${gateway.service-key:}") String serviceKey,
                                 @Value("${gateway.accepted-service-keys:}") String acceptedKeysJson) {
        this.serviceKey = serviceKey;
        this.acceptedKeys = parseKeys(acceptedKeysJson);
    }

    /** 解析分级密钥映射;解析失败降级为空映射(不影响旧单密钥路径) */
    private java.util.Map<String, String> parseKeys(String json) {
        if (json == null || json.isBlank()) {
            return java.util.Map.of();
        }
        try {
            java.util.Map<String, String> map = objectMapper.readValue(json,
                    new com.fasterxml.jackson.core.type.TypeReference<>() {});
            map.values().removeIf(v -> v == null || v.isBlank());
            return map;
        } catch (Exception e) {
            return java.util.Map.of();
        }
    }

    private boolean keyMatches(String key) {
        if (key == null || key.isBlank()) {
            return false;
        }
        // 配置了分级密钥后只接受分级密钥;旧共享密钥仅是未配置分级映射时的兼容路径。
        if (!acceptedKeys.isEmpty()) {
            return acceptedKeys.values().stream().anyMatch(k -> constantTimeEquals(k, key));
        }
        return !serviceKey.isBlank() && constantTimeEquals(serviceKey, key);
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {
        if (serviceKey.isBlank() && acceptedKeys.isEmpty()) {
            writeError(response, 500, "服务未配置 gateway.service-key,无法安全接收内部调用");
            return false;
        }
        // OpenAI 客户端约定把 apiKey 放在 Authorization: Bearer 里,
        // 内部调用方(ai-service)即如此;X-Service-Key 头为显式方式,两者皆可
        String key = request.getHeader("X-Service-Key");
        if (key == null || key.isBlank()) {
            String auth = request.getHeader("Authorization");
            if (auth != null && auth.startsWith("Bearer ")) {
                key = auth.substring(7);
            }
        }
        if (!keyMatches(key)) {
            writeError(response, 401, "Invalid service key");
            return false;
        }
        String userId = request.getHeader("X-User-Id");
        // 用户名由调用方 URL 编码后透传(中文无法直接放 HTTP 头)
        String username = decode(request.getHeader("X-Username"));
        AuthContext.set(new CurrentUser(
                (userId == null || userId.isBlank()) ? "internal" : userId,
                (username == null || username.isBlank()) ? (userId == null ? "internal" : userId) : username,
                false, Set.of()));
        return true;
    }

    private String decode(String s) {
        if (s == null) {
            return null;
        }
        try {
            return java.net.URLDecoder.decode(s, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return s;
        }
    }

    /** 常量时间比较,避免逐字符比较的时序侧信道 */
    private boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null) {
            return false;
        }
        return java.security.MessageDigest.isEqual(
                a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
    }

    @Override
    public void afterCompletion(HttpServletRequest request, HttpServletResponse response,
                                Object handler, Exception ex) {
        AuthContext.clear();
    }

    /** /v1 入口面向 OpenAI SDK,错误体用 OpenAI 兼容结构(SDK 只解析 error 字段) */
    private void writeError(HttpServletResponse response, int code, String message) throws IOException {
        response.setStatus(code);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        ObjectNode error = objectMapper.createObjectNode();
        error.put("message", message);
        error.put("type", "gateway_auth_error");
        error.putNull("param");
        error.putNull("code");
        ObjectNode body = objectMapper.createObjectNode();
        body.set("error", error);
        response.getWriter().write(objectMapper.writeValueAsString(body));
    }
}
