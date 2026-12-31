package com.v3agent.gateway.adapter;

import com.fasterxml.jackson.databind.JsonNode;

/** 适配层统一后的真实 token 用量。 */
public record TokenUsage(int promptTokens, int completionTokens) {

    public static final TokenUsage EMPTY = new TokenUsage(0, 0);

    public int totalTokens() {
        return promptTokens + completionTokens;
    }

    public boolean isEmpty() {
        return promptTokens == 0 && completionTokens == 0;
    }

    public static TokenUsage fromOpenAi(JsonNode response) {
        if (response == null) {
            return EMPTY;
        }
        JsonNode usage = response.path("usage");
        return new TokenUsage(
                usage.path("prompt_tokens").asInt(0),
                usage.path("completion_tokens").asInt(0));
    }
}
