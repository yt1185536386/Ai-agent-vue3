package com.v3agent.gateway.adapter;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.v3agent.gateway.repo.ChannelEntity;
import com.v3agent.gateway.routing.ModelEndpoint;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;

class OpenAiCompatibleAdapterTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private final OpenAiCompatibleAdapter adapter = new OpenAiCompatibleAdapter();

    @Test
    void addsChannelSpecificSearchOptionAtProtocolBoundary() {
        ChannelEntity channel = new ChannelEntity();
        channel.setEnableSearch(true);
        ObjectNode payload = MAPPER.createObjectNode();
        payload.put("model", "test-model");

        ProviderRequest request = adapter.chatRequest(new ModelEndpoint(channel, "test-model"), payload);

        assertEquals("/chat/completions", request.path());
        assertEquals(true, request.body().path("enable_search").asBoolean());
    }

    @Test
    void extractsUsageAcrossFragmentedSseChunksWithoutChangingBytes() throws Exception {
        StreamNormalizer normalizer = adapter.streamNormalizer();
        byte[] first = "data: {\"choices\":[]}\n\n".getBytes(StandardCharsets.UTF_8);
        byte[] second = "data: {\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":7}}\n\n"
                .getBytes(StandardCharsets.UTF_8);

        assertArrayEquals(first, normalizer.onChunk(first, first.length));
        assertArrayEquals(second, normalizer.onChunk(second, second.length));

        assertEquals(new TokenUsage(12, 7), normalizer.usage());
    }
}
