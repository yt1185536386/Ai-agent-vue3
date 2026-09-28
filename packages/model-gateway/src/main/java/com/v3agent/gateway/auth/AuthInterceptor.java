package com.v3agent.gateway.auth;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.v3agent.gateway.common.ApiResponse;
import io.jsonwebtoken.Claims;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Set;

/**
 * 管理端鉴权拦截器(/api/**): 解析 NestJS 网关签发的 Bearer Token
 * (共享 JWT 密钥,本网关只校验不签发),并按 @RequirePermission 做权限码校验。
 * 用户快照与有效权限码经 NestAuthClient 调 NestJS internal 接口获取
 * (权限解析规则唯一权威在 NestJS,本网关不读 users/perm 表)。
 * 快照走 30s TTL 缓存(NestJS 侧写后主动失效自身缓存,本网关靠 TTL 收敛)。
 * 默认拒绝:/api/** 下未标注 @RequirePermission 的接口一律 401,
 * 避免新增接口忘加注解导致裸奔;NestJS 不可达时同样快速失败(默认拒绝)。
 */
@Component
@RequiredArgsConstructor
public class AuthInterceptor implements HandlerInterceptor {

    private final JwtUtil jwtUtil;
    private final NestAuthClient nestAuthClient;

    /** 用户+有效权限码快照缓存:30s TTL(权限写操作都在 NestJS 侧,靠 TTL 失效即可) */
    private record CachedAuth(NestAuthClient.AuthSnapshot snapshot, long at) {}

    private final java.util.concurrent.ConcurrentHashMap<String, CachedAuth> authCache =
            new java.util.concurrent.ConcurrentHashMap<>();

    private static final long AUTH_CACHE_TTL_MS = 30_000;

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {
        if (!(handler instanceof HandlerMethod method)) {
            return true;
        }
        String header = request.getHeader("Authorization");
        String token = (header != null && header.startsWith("Bearer ")) ? header.substring(7) : null;
        CachedAuth cached = null;
        if (token != null) {
            Claims claims = jwtUtil.parse(token);
            if (claims != null) {
                cached = loadAuth(claims.getSubject());
            }
        }
        NestAuthClient.AuthSnapshot user = cached == null ? null : cached.snapshot();

        // 类级 + 方法级 @RequirePermission,方法级优先
        RequirePermission required = method.getMethodAnnotation(RequirePermission.class);
        if (required == null) {
            required = method.getBeanType().getAnnotation(RequirePermission.class);
        }
        if (required == null) {
            // 默认拒绝:/api/** 未标注鉴权要求的接口不对外开放
            writeError(response, 401, "未登录或登录已过期");
            return false;
        }

        if (user == null) {
            writeError(response, 401, "未登录或登录已过期");
            return false;
        }
        if (user.status() != null && user.status() != 1) {
            writeError(response, 403, "账号已被禁用");
            return false;
        }

        boolean isSuper = user.isSuperAdmin();
        String need = required.value();
        if (!isSuper && !RequirePermission.AUTH.equals(need)) {
            if (RequirePermission.SUPER.equals(need)) {
                writeError(response, 403, "仅超级管理员可执行该操作");
                return false;
            }
            Set<String> codes = user.permissionCodes();
            if (!codes.contains(need)) {
                writeError(response, 403, "没有访问权限");
                return false;
            }
            AuthContext.set(new CurrentUser(user.userId(), user.username(), false, codes));
            return true;
        }
        AuthContext.set(new CurrentUser(user.userId(), user.username(), isSuper,
                isSuper ? user.permissionCodes() : Set.of()));
        return true;
    }

    /** 加载用户与有效权限码(带 30s TTL 缓存);用户不存在或 NestJS 不可达返回 null */
    private CachedAuth loadAuth(String userId) {
        if (userId == null || userId.isBlank()) {
            return null;
        }
        CachedAuth hit = authCache.get(userId);
        long now = System.currentTimeMillis();
        if (hit != null && now - hit.at() < AUTH_CACHE_TTL_MS) {
            return hit;
        }
        NestAuthClient.AuthSnapshot snapshot = nestAuthClient.fetch(userId);
        if (snapshot == null) {
            // 区别于缓存未命中:远端明确失败(用户已删/网关不可达),不写入缓存,快速失败
            return null;
        }
        CachedAuth fresh = new CachedAuth(snapshot, now);
        authCache.put(userId, fresh);
        // 简单防膨胀:超量时整体清空(正常规模下用户数远小于该值)
        if (authCache.size() > 10_000) {
            authCache.clear();
        }
        return fresh;
    }

    @Override
    public void afterCompletion(HttpServletRequest request, HttpServletResponse response,
                                Object handler, Exception ex) {
        AuthContext.clear();
    }

    private void writeError(HttpServletResponse response, int code, String message) throws IOException {
        response.setStatus(code);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        response.getWriter().write(objectMapper.writeValueAsString(ApiResponse.error(code, message)));
    }
}
