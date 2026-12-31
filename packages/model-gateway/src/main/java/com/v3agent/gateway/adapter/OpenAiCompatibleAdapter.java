package com.v3agent.gateway.adapter;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.v3agent.gateway.routing.ModelEndpoint;
import org.springframework.stereotype.Component;

/**
 * OpenAI 兼容协议:DeepSeek、GLM、Kimi、百炼等兼容端点复用此适配器。
 * provider 仅作来源标识,upstreamFormat=openai 才选择本协议实现。
 */
@Component
public class OpenAiCompatibleAdapter implements ProviderAdapter {

    @Override
    public String format() {
        return "openai";
    }

    @Override
    public ProviderRequest chatRequest(ModelEndpoint endpoint, ObjectNode canonicalRequest) {
        if (Boolean.TRUE.equals(endpoint.channel().getEnableSearch())
                && !canonicalRequest.has("enable_search")) {
            canonicalRequest.put("enable_search", true);
        }
        return ProviderRequest.post("/chat/completions", canonicalRequest);
    }

    @Override
    public TokenUsage chatUsage(JsonNode normalizedResponse) {
        return TokenUsage.fromOpenAi(normalizedResponse);
    }

    @Override
    public ProviderRequest embeddingsRequest(ModelEndpoint endpoint, ObjectNode canonicalRequest) {
        return ProviderRequest.post("/embeddings", canonicalRequest);
    }

    @Override
    public TokenUsage embeddingUsage(JsonNode normalizedResponse) {
        if (normalizedResponse == null) {
            return TokenUsage.EMPTY;
        }
        return new TokenUsage(normalizedResponse.path("usage").path("total_tokens").asInt(0), 0);
    }

    @Override
    public ProviderRequest modelsRequest(ModelEndpoint endpoint) {
        return ProviderRequest.get("/models");
    }

    @Override
    public StreamNormalizer streamNormalizer() {
        return new OpenAiStreamNormalizer();
    }
}
