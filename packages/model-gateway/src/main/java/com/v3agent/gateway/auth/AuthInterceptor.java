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
import java.time.ZoneId;
import java.util.Set;

/**
 * 管理端鉴权拦截器(/api/**): 解析 NestJS 网关签发的 Bearer Token
 * (共享 JWT 密钥,本网关只校验不签发),并按 @RequirePermission 做权限码校验。
 * 用户快照与有效权限码经 NestAuthClient 调 NestJS internal 接口获取
 * (权限解析规则唯一权威在 NestJS,本网关不读 users/perm 表)。
 * 快照缓存(TTL/LRU/stale-on-error 降级)统一收在 NestAuthClient 内,本拦截器不重复缓存。
 * 默认拒绝:/api/** 下未标注 @RequirePermission 的接口一律 401,
 * 避免新增接口忘加注解导致裸奔;快照不可得时同样快速失败(默认拒绝)。
 */
@Component
@RequiredArgsConstructor
public class AuthInterceptor implements HandlerInterceptor {

    private final JwtUtil jwtUtil;
    private final NestAuthClient nestAuthClient;

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {
        if (!(handler instanceof HandlerMethod method)) {
            return true;
        }
        String header = request.getHeader("Authorization");
        String token = (header != null && header.startsWith("Bearer ")) ? header.substring(7) : null;
        NestAuthClient.AuthSnapshot user = null;
        boolean passwordRotated = false;
        if (token != null) {
            Claims claims = jwtUtil.parse(token);
            // refresh token(30d)只能用于 NestJS /auth/refresh 换新,不能访问管理端接口
            if (claims != null && "refresh".equals(claims.get("type"))) {
                claims = null;
            }
            if (claims != null) {
                user = nestAuthClient.fetch(claims.getSubject());
                // 改密后旧 JWT 立即失效:签发时间早于最近改密时间则拒绝
                // (evict 推送已清缓存,此处拿到的是回源后的最新 passwordChangedAt)
                if (user != null && user.passwordChangedAt() != null && claims.getIssuedAt() != null
                        && claims.getIssuedAt().toInstant().isBefore(
                                user.passwordChangedAt().atZone(ZoneId.systemDefault()).toInstant())) {
                    passwordRotated = true;
                }
            }
        }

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
        if (passwordRotated) {
            writeError(response, 401, "密码已修改,请重新登录");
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
