package com.v3agent.gateway.adapter;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.Map;

/** 适配层生成的协议相关请求;实例层只负责补认证、连接配置并发送。 */
public record ProviderRequest(
        Method method,
        String path,
        JsonNode body,
        Map<String, String> headers
) {
    public enum Method { GET, POST }

    public ProviderRequest {
        headers = headers == null ? Map.of() : Map.copyOf(headers);
    }

    public static ProviderRequest get(String path) {
        return new ProviderRequest(Method.GET, path, null, Map.of());
    }

    public static ProviderRequest post(String path, JsonNode body) {
        return new ProviderRequest(Method.POST, path, body, Map.of());
    }
}
