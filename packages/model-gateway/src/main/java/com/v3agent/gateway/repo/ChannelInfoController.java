package com.v3agent.gateway.repo;

import com.v3agent.gateway.common.ApiResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 内部渠道信息接口（/v1/**），供内部微服务查询渠道配置。
 * 鉴权走 ServiceKeyInterceptor，需要携带内部服务密钥。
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
}
