package com.v3agent.gateway.invoke;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.v3agent.gateway.access.InvokeAccessService;
import com.v3agent.gateway.adapter.ProviderAdapter;
import com.v3agent.gateway.adapter.ProviderAdapterRegistry;
import com.v3agent.gateway.adapter.ProviderRequest;
import com.v3agent.gateway.adapter.TokenUsage;
import com.v3agent.gateway.auth.CurrentUser;
import com.v3agent.gateway.client.UpstreamClient;
import com.v3agent.gateway.metering.InvocationMetering;
import com.v3agent.gateway.ratelimit.DailyQuota;
import com.v3agent.gateway.ratelimit.PolicyService;
import com.v3agent.gateway.ratelimit.RateLimiter;
import com.v3agent.gateway.repo.ChannelEntity;
import com.v3agent.gateway.repo.ChannelService;
import com.v3agent.gateway.routing.ModelEndpoint;
import com.v3agent.gateway.routing.ModelRouter;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** 验证新增原生协议只需实现适配器,调用编排无需感知其请求和响应结构。 */
class InvokeServiceCustomAdapterTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Test
    void nativeProviderIsTranslatedAtAdapterBoundary() {
        ChannelEntity channel = new ChannelEntity();
        channel.setId("custom-1");
        channel.setName("custom");
        channel.setUpstreamFormat("custom");
        ModelEndpoint endpoint = new ModelEndpoint(channel, "custom-model");

        InvokeAccessService access = mock(InvokeAccessService.class);
        when(access.check(any(), any())).thenReturn("custom-model");
        ModelRouter router = mock(ModelRouter.class);
        when(router.selectCandidates("custom-model", "custom")).thenReturn(List.of(endpoint));
        UpstreamClient client = mock(UpstreamClient.class);
        ObjectNode nativeResponse = MAPPER.createObjectNode();
        nativeResponse.put("text", "native answer");
        nativeResponse.put("input_tokens", 3);
        nativeResponse.put("output_tokens", 4);
        when(client.execute(eq(endpoint), any())).thenReturn(nativeResponse);

        PolicyService policies = mock(PolicyService.class);
        when(policies.rateLimitPolicies()).thenReturn(List.of());
        InvokeLogRepository logs = mock(InvokeLogRepository.class);
        when(logs.save(any())).thenAnswer(invocation -> invocation.getArgument(0));
        InvocationMetering metering = new InvocationMetering(
                mock(RateLimiter.class), policies, mock(DailyQuota.class), logs);
        ProviderAdapterRegistry adapters = new ProviderAdapterRegistry(List.of(new NativeAdapter()));
        InvokeService service = new InvokeService(access, router, adapters, client, metering,
                mock(ChannelService.class), 65536);
        ObjectNode payload = MAPPER.createObjectNode();
        payload.put("model", "custom-model");
        payload.putArray("messages").addObject().put("role", "user").put("content", "hello");

        JsonNode response = service.chatCompletions(
                new CurrentUser("u1", "eric", false, Set.of()), payload, "custom");

        ArgumentCaptor<ProviderRequest> request = ArgumentCaptor.forClass(ProviderRequest.class);
        verify(client).execute(eq(endpoint), request.capture());
        assertEquals("/native/chat", request.getValue().path());
        assertEquals("1", request.getValue().headers().get("X-Protocol-Version"));
        assertEquals("hello", request.getValue().body().path("prompt").asText());
        assertEquals("native answer",
                response.path("choices").get(0).path("message").path("content").asText());
        ArgumentCaptor<InvokeLogEntity> log = ArgumentCaptor.forClass(InvokeLogEntity.class);
        verify(logs).save(log.capture());
        assertEquals(7, log.getValue().getTotalTokens());
    }

    private static final class NativeAdapter implements ProviderAdapter {
        @Override
        public String format() {
            return "custom";
        }

        @Override
        public ProviderRequest chatRequest(ModelEndpoint endpoint, ObjectNode input) {
            ObjectNode nativeRequest = MAPPER.createObjectNode();
            nativeRequest.put("prompt", input.path("messages").get(0).path("content").asText());
            return new ProviderRequest(ProviderRequest.Method.POST, "/native/chat", nativeRequest,
                    Map.of("X-Protocol-Version", "1"));
        }

        @Override
        public JsonNode chatResponse(ModelEndpoint endpoint, JsonNode nativeResponse) {
            ObjectNode normalized = MAPPER.createObjectNode();
            normalized.putArray("choices").addObject()
                    .putObject("message").put("role", "assistant")
                    .put("content", nativeResponse.path("text").asText());
            normalized.putObject("usage")
                    .put("prompt_tokens", nativeResponse.path("input_tokens").asInt())
                    .put("completion_tokens", nativeResponse.path("output_tokens").asInt());
            return normalized;
        }

        @Override
        public TokenUsage chatUsage(JsonNode normalizedResponse) {
            return TokenUsage.fromOpenAi(normalizedResponse);
        }
    }
}
