package com.v3agent.gateway.adapter;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.v3agent.gateway.common.BizException;
import com.v3agent.gateway.routing.ModelEndpoint;

/**
 * 厂商协议适配器。新增外部模型来源时实现并注册为 Spring Bean,
 * 路由、限流、Fallback、实例调用与计量代码均无需修改。
 */
public interface ProviderAdapter {

    /** 对应 channels.upstreamFormat,统一使用小写,例如 openai / anthropic。 */
    String format();

    ProviderRequest chatRequest(ModelEndpoint endpoint, ObjectNode canonicalRequest);

    /** 返回值必须遵守对外的 OpenAI 兼容响应契约。 */
    default JsonNode chatResponse(ModelEndpoint endpoint, JsonNode upstreamResponse) {
        return upstreamResponse;
    }

    default TokenUsage chatUsage(JsonNode normalizedResponse) {
        return TokenUsage.EMPTY;
    }

    default ProviderRequest embeddingsRequest(ModelEndpoint endpoint, ObjectNode canonicalRequest) {
        throw unsupported("embeddings");
    }

    default JsonNode embeddingsResponse(ModelEndpoint endpoint, JsonNode upstreamResponse) {
        return upstreamResponse;
    }

    default TokenUsage embeddingUsage(JsonNode normalizedResponse) {
        return TokenUsage.EMPTY;
    }

    /** 模型列表也必须归一化为 OpenAI 的 { data: [{ id }] } 结构。 */
    default ProviderRequest modelsRequest(ModelEndpoint endpoint) {
        throw unsupported("models");
    }

    default JsonNode modelsResponse(ModelEndpoint endpoint, JsonNode upstreamResponse) {
        return upstreamResponse;
    }

    default StreamNormalizer streamNormalizer() {
        throw unsupported("stream");
    }

    /** 厂商错误码在这里统一成网关状态与可重试语义,路由层不识别厂商细节。 */
    default ProviderFailure classifyFailure(Throwable error) {
        return ProviderFailure.from(error);
    }

    private BizException unsupported(String operation) {
        return BizException.badRequest("上游协议[" + format() + "]暂不支持 " + operation + " 操作");
    }
}
