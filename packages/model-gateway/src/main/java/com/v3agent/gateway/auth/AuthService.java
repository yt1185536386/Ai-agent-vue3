package com.v3agent.gateway.auth;

import com.v3agent.gateway.common.BizException;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/**
 * 管理端当前用户信息(读收口):用户资料经 NestAuthClient 从
 * NestJS internal 接口获取,本网关不再直读 users 表。
 */
@Service
@RequiredArgsConstructor
public class AuthService {

    private final NestAuthClient nestAuthClient;

    /** 脱敏用户信息(与原 users 表投影字段一致) */
    public record SafeUser(String id, String username, String email, String displayName,
                           String avatar, Boolean isSuperAdmin, Integer jobLevelId,
                           Integer departmentId, String deptPosition, Integer status,
                           java.time.LocalDateTime lastLoginAt) {
    }

    public SafeUser me(String userId) {
        NestAuthClient.AuthSnapshot s = nestAuthClient.fetch(userId);
        if (s == null) {
            throw BizException.notFound("用户不存在");
        }
        return new SafeUser(s.userId(), s.username(), s.email(), s.displayName(),
                s.avatar(), s.isSuperAdmin(), s.jobLevelId(), s.departmentId(),
                s.deptPosition(), s.status(), s.lastLoginAt());
    }
}
