package com.v3agent.gateway.crypto;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Base64;

/**
 * 渠道 API Key 加密服务：AES-256-GCM。
 *
 * 设计要点：
 * - 主密钥从环境变量 {@code GATEWAY_API_KEY_ENCRYPTION_KEY} 读取，不落代码/配置/数据库
 * - 密钥为 32 字节（256 位）的 Base64 编码；生成方式：{@code openssl rand -base64 32}
 * - GCM 模式带认证，IV 随机生成并随密文存储，防篡改
 * - 存储格式：{@code v1:} + Base64(IV ‖ 密文 ‖ 认证标签)，版本前缀便于未来密钥轮换
 *
 * 安全语义：
 * - {@link #decrypt} 对已加密值解密失败时抛 SecurityException（fail-close），
 *   绝不把密文当作明文 key 透传给上游
 * - 主密钥未配置时不阻断启动，但加密/解密均不可用（isConfigured=false），
 *   生产环境必须配置主密钥
 */
@Component
public class ApiKeyEncryptionService {

    private static final Logger log = LoggerFactory.getLogger(ApiKeyEncryptionService.class);

    private static final String ALGORITHM = "AES";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_IV_LENGTH = 12;   // 96 bits
    private static final int GCM_TAG_LENGTH = 128; // 128 bits

    /** 密文版本前缀：标识「已加密 + v1 格式」，用于区分历史明文、支持未来轮换 */
    public static final String PREFIX = "v1:";

    private final SecretKeySpec secretKey;
    private final boolean configured;
    private final SecureRandom secureRandom = new SecureRandom();

    public ApiKeyEncryptionService(@Value("${gateway.crypto.encryption-key:}") String encryptionKey) {
        if (encryptionKey == null || encryptionKey.isBlank()) {
            log.warn("渠道密钥加密主密钥未配置（环境变量 GATEWAY_API_KEY_ENCRYPTION_KEY），"
                    + "apiKey 将保持明文存储。生产环境必须配置！");
            this.secretKey = null;
            this.configured = false;
        } else {
            byte[] keyBytes;
            try {
                keyBytes = Base64.getDecoder().decode(encryptionKey);
            } catch (IllegalArgumentException e) {
                throw new IllegalArgumentException(
                        "GATEWAY_API_KEY_ENCRYPTION_KEY 必须是合法的 Base64 编码", e);
            }
            if (keyBytes.length != 32) {
                throw new IllegalArgumentException(
                        "GATEWAY_API_KEY_ENCRYPTION_KEY 必须是 32 字节（256 位）的 Base64 编码，当前长度：" + keyBytes.length);
            }
            this.secretKey = new SecretKeySpec(keyBytes, ALGORITHM);
            this.configured = true;
            log.info("渠道 API Key 加密服务已初始化（AES-256-GCM）");
        }
    }

    /** 主密钥是否已配置 */
    public boolean isConfigured() {
        return configured;
    }

    /** 判断值是否已是加密格式（幂等迁移依据：带版本前缀即视为已加密，不再重复加密） */
    public boolean isEncrypted(String value) {
        return value != null && value.startsWith(PREFIX);
    }

    /**
     * 加密明文 apiKey；已是加密格式或为空时原样返回（幂等）。
     * 未配置主密钥时原样返回明文（不阻断启动，由 isConfigured 提示运维补齐）。
     */
    public String encrypt(String plainKey) {
        if (plainKey == null || plainKey.isBlank() || isEncrypted(plainKey)) {
            return plainKey;
        }
        if (!configured) {
            return plainKey;
        }
        try {
            byte[] iv = new byte[GCM_IV_LENGTH];
            secureRandom.nextBytes(iv);

            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, secretKey, new GCMParameterSpec(GCM_TAG_LENGTH, iv));
            byte[] encrypted = cipher.doFinal(plainKey.getBytes(StandardCharsets.UTF_8));

            byte[] combined = new byte[iv.length + encrypted.length];
            System.arraycopy(iv, 0, combined, 0, iv.length);
            System.arraycopy(encrypted, 0, combined, iv.length, encrypted.length);

            return PREFIX + Base64.getEncoder().encodeToString(combined);
        } catch (Exception e) {
            throw new SecurityException("API Key 加密失败", e);
        }
    }

    /**
     * 解密：明文（历史数据/未配置主密钥）原样返回；密文解密失败抛 SecurityException（fail-close）。
     */
    public String decrypt(String value) {
        if (value == null || value.isBlank()) {
            return value;
        }
        if (!isEncrypted(value)) {
            return value;
        }
        if (!configured) {
            throw new SecurityException("渠道密钥为加密格式但主密钥未配置（GATEWAY_API_KEY_ENCRYPTION_KEY）");
        }
        try {
            byte[] combined = Base64.getDecoder().decode(value.substring(PREFIX.length()));
            byte[] iv = new byte[GCM_IV_LENGTH];
            byte[] encrypted = new byte[combined.length - GCM_IV_LENGTH];
            System.arraycopy(combined, 0, iv, 0, GCM_IV_LENGTH);
            System.arraycopy(combined, GCM_IV_LENGTH, encrypted, 0, encrypted.length);

            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, secretKey, new GCMParameterSpec(GCM_TAG_LENGTH, iv));
            return new String(cipher.doFinal(encrypted), StandardCharsets.UTF_8);
        } catch (Exception e) {
            throw new SecurityException("API Key 解密失败：主密钥错误或数据已损坏", e);
        }
    }
}
