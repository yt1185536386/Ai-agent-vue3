package com.v3agent.gateway.config;

import com.v3agent.gateway.crypto.ApiKeyEncryptionService;
import com.v3agent.gateway.repo.ChannelEntity;
import com.v3agent.gateway.repo.ChannelRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;

/**
 * 渠道密钥明文迁移器：启动时把 channels 表中的历史明文 apiKey 加密为 v1: 密文。
 *
 * 幂等：靠 {@link ApiKeyEncryptionService#isEncrypted} 判断，已加密行跳过，可反复启动。
 * 时机：在 DataInitializer 之后运行（Order 靠后），种子数据本就加密则迁移为 0 行。
 * 安全：主密钥未配置时跳过迁移并告警，不阻断启动；配置后下次启动自动完成迁移。
 */
@Slf4j
@Component
@Order(1) // 在 DataInitializer(默认 Order=LOWEST_PRECEDENCE) 之后执行
@RequiredArgsConstructor
public class ApiKeyMigrationRunner implements ApplicationRunner {

    private final ChannelRepository channelRepository;
    private final ApiKeyEncryptionService encryptionService;

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        if (!encryptionService.isConfigured()) {
            log.warn("主密钥未配置(GATEWAY_API_KEY_ENCRYPTION_KEY),跳过渠道密钥明文迁移;"
                    + "配置后重启即可自动完成加密迁移");
            return;
        }
        List<ChannelEntity> plaintext = new ArrayList<>();
        for (ChannelEntity c : channelRepository.findAll()) {
            if (!encryptionService.isEncrypted(c.getApiKey())) {
                c.setApiKey(encryptionService.encrypt(c.getApiKey()));
                plaintext.add(c);
            }
        }
        if (plaintext.isEmpty()) {
            return;
        }
        channelRepository.saveAll(plaintext);
        log.info("渠道密钥明文迁移完成,共加密 {} 条渠道(其中含占位密钥的行也一并加密)", plaintext.size());
    }
}
