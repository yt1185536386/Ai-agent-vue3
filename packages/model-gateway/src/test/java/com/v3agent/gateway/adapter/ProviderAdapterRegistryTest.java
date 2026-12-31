package com.v3agent.gateway.adapter;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.v3agent.gateway.common.BizException;
import com.v3agent.gateway.routing.ModelEndpoint;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ProviderAdapterRegistryTest {

    private final OpenAiCompatibleAdapter openAi = new OpenAiCompatibleAdapter();

    @Test
    void resolvesOpenAiAndDefaultsBlankFormat() {
        ProviderAdapterRegistry registry = new ProviderAdapterRegistry(List.of(openAi));

        assertSame(openAi, registry.require("openai"));
        assertSame(openAi, registry.require((String) null));
        assertEquals(List.of("openai"), registry.supportedFormats());
    }

    @Test
    void rejectsUnknownProtocolInsteadOfSilentlyUsingOpenAi() {
        ProviderAdapterRegistry registry = new ProviderAdapterRegistry(List.of(openAi));

        BizException error = assertThrows(BizException.class, () -> registry.require("anthropic"));

        assertEquals(400, error.getHttpStatus());
        assertTrue(error.getMessage().contains("anthropic"));
        assertTrue(error.getMessage().contains("openai"));
    }

    @Test
    void aNewProviderBeanIsDiscoveredWithoutChangingRouter() {
        ProviderAdapter custom = new ProviderAdapter() {
            @Override
            public String format() {
                return "custom";
            }

            @Override
            public ProviderRequest chatRequest(ModelEndpoint endpoint, ObjectNode canonicalRequest) {
                return ProviderRequest.post("/custom-chat", canonicalRequest);
            }
        };
        ProviderAdapterRegistry registry = new ProviderAdapterRegistry(List.of(openAi, custom));

        assertSame(custom, registry.require("CUSTOM"));
        assertEquals(List.of("custom", "openai"), registry.supportedFormats());
    }

    @Test
    void duplicateProtocolRegistrationFailsAtStartup() {
        assertThrows(IllegalStateException.class,
                () -> new ProviderAdapterRegistry(List.of(openAi, new OpenAiCompatibleAdapter())));
    }
}
