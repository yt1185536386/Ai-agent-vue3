package com.v3agent.gateway.auth;

import com.v3agent.gateway.common.ApiResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * 内部鉴权缓存失效端点(/internal/auth,由 ServiceKeyInterceptor 保护):
 * NestJS 权限/用户写操作后推送,清除网关侧鉴权快照缓存,
 * 使封禁/改权限/改密实时生效,不必等快照 TTL 过期。
 */
@RestController
@RequestMapping("/internal/auth")
@RequiredArgsConstructor
public class InternalAuthEvictController {

    private final NestAuthClient nestAuthClient;

    /** body: { "userId": "..." } 清单用户;{ "all": true } 或空 body 表示全量清除 */
    @PostMapping("/evict")
    public ApiResponse<Void> evict(@RequestBody(required = false) Map<String, Object> body) {
        Object userId = body == null ? null : body.get("userId");
        if (userId instanceof String id && !id.isBlank()) {
            nestAuthClient.evict(id);
        } else {
            nestAuthClient.evictAll();
        }
        return ApiResponse.ok("鉴权快照缓存已失效");
    }
}
