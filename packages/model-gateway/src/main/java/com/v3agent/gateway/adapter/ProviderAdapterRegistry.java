package com.v3agent.gateway.adapter;

import com.v3agent.gateway.common.BizException;
import com.v3agent.gateway.repo.ChannelEntity;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** 按 upstreamFormat 显式注册协议适配器,禁止静默回退到错误协议。 */
@Component
public class ProviderAdapterRegistry {

    private final Map<String, ProviderAdapter> adapters;

    public ProviderAdapterRegistry(List<ProviderAdapter> discovered) {
        Map<String, ProviderAdapter> registered = new LinkedHashMap<>();
        for (ProviderAdapter adapter : discovered) {
            String format = normalize(adapter.format());
            ProviderAdapter previous = registered.putIfAbsent(format, adapter);
            if (previous != null) {
                throw new IllegalStateException("重复注册上游协议适配器: " + format);
            }
        }
        this.adapters = Map.copyOf(registered);
    }

    public ProviderAdapter require(ChannelEntity channel) {
        return require(channel.getUpstreamFormat());
    }

    public ProviderAdapter require(String format) {
        String normalized = normalize(format);
        ProviderAdapter adapter = adapters.get(normalized);
        if (adapter == null) {
            throw BizException.badRequest("未安装上游协议[" + normalized + "]的适配器,已支持: "
                    + String.join(", ", supportedFormats()));
        }
        return adapter;
    }

    public List<String> supportedFormats() {
        return adapters.keySet().stream().sorted().toList();
    }

    private static String normalize(String format) {
        return format == null || format.isBlank()
                ? "openai" : format.trim().toLowerCase(Locale.ROOT);
    }
}
