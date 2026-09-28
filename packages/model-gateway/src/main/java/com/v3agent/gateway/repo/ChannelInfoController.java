package com.v3agent.gateway.repo;

import com.v3agent.gateway.common.ApiResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 内部渠道信息接口（/v1/**），供内部微服务查询渠道配置。
 * 鉴权走 ServiceKeyInterceptor，需要携带内部服务密钥。
 * 渠道密钥唯一来源是 channels 表（管理端「仓库管理」维护）；
 * 唯一的密钥下发口是 {@link #apiKey}，仅供无 OpenAI 兼容替代的原生 SDK
 * 调用方（ASR/rerank）运行时获取，调用方须缓存且禁止落盘/写日志。
 */
@RestController
@RequestMapping("/v1/channels")
@RequiredArgsConstructor
public class ChannelInfoController {

    private final ChannelService channelService;

    /**
     * 启用渠道列表(ai-service 注册表与 NestJS ModelsService 用):
     * 只暴露 channelKey/name/开关位/模型列表,baseUrl/apiKey 等真实密钥永不下发。
     * 语义与原消费方 SQL 对齐:status=1 且 channelKey 非空,按 priority 排序。
     */
    @GetMapping
    public ApiResponse<List<ChannelSummary>> listEnabled() {
        List<ChannelSummary> list = channelService.listEnabled().stream()
                .filter(c -> c.getChannelKey() != null && !c.getChannelKey().isBlank())
                .map(c -> new ChannelSummary(
                        c.getChannelKey(),
                        c.getName(),
                        Boolean.TRUE.equals(c.getEnableSearch()),
                        Boolean.TRUE.equals(c.getSupportsTools()),
                        ChannelService.parseModels(c.getModels())))
                .toList();
        return ApiResponse.ok(list, "查询启用渠道成功");
    }

    public record ChannelSummary(
            String channelKey,
            String name,
            boolean enableSearch,
            boolean supportsTools,
            List<String> models
    ) {}

    @GetMapping("/{channelKey}")
    public ApiResponse<ChannelInfo> getByKey(@PathVariable String channelKey) {
        ChannelEntity entity = channelService.findEnabledByKey(channelKey);
        ChannelInfo info = new ChannelInfo(
                entity.getId(),
                entity.getName(),
                entity.getChannelKey(),
                entity.getProvider(),
                entity.getBaseUrl(),
                entity.getModels() == null ? List.of() : ChannelService.parseModels(entity.getModels()),
                Boolean.TRUE.equals(entity.getEnableSearch())
        );
        return ApiResponse.ok(info, "查询渠道成功");
    }

    public record ChannelInfo(
            String id,
            String name,
            String channelKey,
            String provider,
            String baseUrl,
            List<String> models,
            boolean enableSearch
    ) {}

    /**
     * 渠道真实密钥下发（仅限内部服务,ASR/rerank 等百炼原生 SDK 调用方）。
     * 密钥统一存 channels 表,不再出现在任何 .env/代码/文档;
     * 调用方必须内存缓存(建议 ≥10 分钟)并周期性重取,禁止写入文件或日志。
     */
    @GetMapping("/{channelKey}/api-key")
    public ApiResponse<Map<String, String>> apiKey(@PathVariable String channelKey) {
        ChannelEntity entity = channelService.findEnabledByKey(channelKey);
        String key = entity.getApiKey() == null ? "" : entity.getApiKey();
        if (key.isBlank() || "sk-please-config-me".equals(key)) {
            throw new IllegalStateException("渠道 " + channelKey + " 尚未配置真实密钥,请在管理端仓库管理中设置");
        }
        return ApiResponse.ok(Map.of("apiKey", key), "查询渠道密钥成功");
    }
}
