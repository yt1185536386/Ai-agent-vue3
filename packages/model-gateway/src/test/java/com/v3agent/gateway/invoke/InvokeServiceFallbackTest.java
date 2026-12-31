package com.v3agent.gateway.invoke;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;
import com.v3agent.gateway.access.InvokeAccessService;
import com.v3agent.gateway.adapter.OpenAiCompatibleAdapter;
import com.v3agent.gateway.adapter.ProviderAdapterRegistry;
import com.v3agent.gateway.auth.CurrentUser;
import com.v3agent.gateway.client.UpstreamClient;
import com.v3agent.gateway.common.BizException;
import com.v3agent.gateway.metering.InvocationMetering;
import com.v3agent.gateway.ratelimit.CircuitBreaker;
import com.v3agent.gateway.ratelimit.DailyQuota;
import com.v3agent.gateway.ratelimit.PolicyEntity;
import com.v3agent.gateway.ratelimit.PolicyService;
import com.v3agent.gateway.ratelimit.RateLimiter;
import com.v3agent.gateway.repo.ChannelEntity;
import com.v3agent.gateway.repo.ChannelService;
import com.v3agent.gateway.routing.ModelRouter;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.mock.web.MockHttpServletResponse;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** 不起 Spring 容器,用真实本地 HTTP 验证分层编排、故障转移与日志次数。 */
class InvokeServiceFallbackTest {
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private HttpServer primaryServer;
    private HttpServer backupServer;
    private final AtomicInteger primaryStatus = new AtomicInteger(503);
    private final AtomicInteger primaryHits = new AtomicInteger();
    private final AtomicInteger backupHits = new AtomicInteger();
    private InvokeService service;
    private InvokeLogRepository logRepository;
    private PolicyService policies;
    private RateLimiter rateLimiter;

    @BeforeEach
    void setUp() throws IOException {
        primaryHits.set(0);
        backupHits.set(0);
        primaryStatus.set(503);
        primaryServer = upstream(0, primaryStatus, primaryHits);
        backupServer = upstream(0, new AtomicInteger(200), backupHits);

        ChannelEntity primary = channel("p1", "primary", primaryServer);
        ChannelEntity backup = channel("b1", "backup", backupServer);
        ChannelService channels = mock(ChannelService.class);
        when(channels.findEnabledByKey("primary")).thenReturn(primary);
        when(channels.findForModel("test-model")).thenReturn(List.of(primary, backup));

        policies = mock(PolicyService.class);
        when(policies.rateLimitPolicies()).thenReturn(List.of());
        when(policies.circuitBreakerPolicies()).thenReturn(List.of());
        rateLimiter = mock(RateLimiter.class);
        CircuitBreaker circuitBreaker = mock(CircuitBreaker.class);
        DailyQuota dailyQuota = mock(DailyQuota.class);
        logRepository = mock(InvokeLogRepository.class);
        when(logRepository.save(any())).thenAnswer(invocation -> invocation.getArgument(0));

        ProviderAdapterRegistry adapters = new ProviderAdapterRegistry(List.of(new OpenAiCompatibleAdapter()));
        InvokeAccessService access = new InvokeAccessService(policies, rateLimiter, dailyQuota);
        ModelRouter router = new ModelRouter(channels, policies, circuitBreaker, adapters, true, 2);
        InvocationMetering metering = new InvocationMetering(rateLimiter, policies, dailyQuota, logRepository);
        service = new InvokeService(access, router, adapters, new UpstreamClient(2000, 2000),
                metering, channels, 65536);
    }

    @AfterEach
    void tearDown() {
        primaryServer.stop(0);
        backupServer.stop(0);
    }

    @Test
    void fallsBackToSameModelChannelAndWritesBothAttemptLogs() {
        ObjectNode payload = MAPPER.createObjectNode();
        payload.put("model", "test-model");
        payload.putArray("messages").addObject().put("role", "user").put("content", "hello");

        var response = service.chatCompletions(user(), payload, "primary");

        assertEquals("backup-answer", response.path("choices").get(0).path("message").path("content").asText());
        assertEquals(1, primaryHits.get());
        assertEquals(1, backupHits.get());
        ArgumentCaptor<InvokeLogEntity> logs = ArgumentCaptor.forClass(InvokeLogEntity.class);
        verify(logRepository, org.mockito.Mockito.times(2)).save(logs.capture());
        assertEquals(0, logs.getAllValues().get(0).getStatus());
        assertEquals(1, logs.getAllValues().get(1).getStatus());
        assertEquals("backup", logs.getAllValues().get(1).getChannelName());
    }

    @Test
    void globalRateLimitIsChargedOnceAcrossFallback() {
        PolicyEntity global = mock(PolicyEntity.class);
        when(global.getTargetType()).thenReturn(PolicyEntity.TARGET_GLOBAL);
        when(policies.rateLimitPolicies()).thenReturn(List.of(global));
        ObjectNode payload = MAPPER.createObjectNode();
        payload.put("model", "test-model");
        payload.putArray("messages").addObject().put("role", "user").put("content", "hello");

        service.chatCompletions(user(), payload, "primary");

        verify(rateLimiter).acquireOrThrow(global, null);
        assertEquals(1, primaryHits.get());
        assertEquals(1, backupHits.get());
    }

    @Test
    void business400DoesNotFallBackAndKeepsHttpStatus() {
        primaryStatus.set(400);
        ObjectNode payload = MAPPER.createObjectNode();
        payload.put("model", "test-model");
        payload.putArray("messages").addObject().put("role", "user").put("content", "bad");

        BizException error = assertThrows(BizException.class,
                () -> service.chatCompletions(user(), payload, "primary"));

        assertEquals(400, error.getHttpStatus());
        assertEquals(1, primaryHits.get());
        assertEquals(0, backupHits.get());
        verify(logRepository).save(any());
    }

    @Test
    void streamFallsBackBeforeWritingAnyResponse() throws Exception {
        ObjectNode payload = MAPPER.createObjectNode();
        payload.put("model", "test-model");
        payload.put("stream", true);
        payload.putArray("messages").addObject().put("role", "user").put("content", "hello");
        MockHttpServletResponse response = new MockHttpServletResponse();

        service.chatCompletionsStream(user(), payload, "primary", response);

        assertEquals(200, response.getStatus());
        assertEquals(1, primaryHits.get());
        assertEquals(1, backupHits.get());
        org.junit.jupiter.api.Assertions.assertTrue(
                response.getContentAsString().contains("backup-answer"));
        verify(logRepository, org.mockito.Mockito.times(2)).save(any());
    }

    @Test
    void streamRejects204InsteadOfCommittingAnEmptySuccessfulResponse() {
        primaryStatus.set(204);
        ObjectNode payload = MAPPER.createObjectNode();
        payload.put("model", "test-model");
        payload.put("stream", true);
        payload.putArray("messages").addObject().put("role", "user").put("content", "hello");
        MockHttpServletResponse response = new MockHttpServletResponse();

        BizException error = assertThrows(BizException.class,
                () -> service.chatCompletionsStream(user(), payload, "primary", response));

        assertEquals(204, error.getHttpStatus());
        assertEquals(0, backupHits.get());
        org.junit.jupiter.api.Assertions.assertFalse(response.isCommitted());
    }

    private CurrentUser user() {
        return new CurrentUser("u1", "eric", false, Set.of());
    }

    private static ChannelEntity channel(String id, String key, HttpServer server) {
        ChannelEntity channel = new ChannelEntity();
        channel.setId(id);
        channel.setName(key);
        channel.setChannelKey(key);
        channel.setBaseUrl("http://127.0.0.1:" + server.getAddress().getPort() + "/v1");
        channel.setApiKey("test");
        channel.setModels("[\"test-model\"]");
        return channel;
    }

    private static HttpServer upstream(int port, AtomicInteger status, AtomicInteger hits) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
        server.createContext("/v1/chat/completions", exchange -> {
            hits.incrementAndGet();
            int code = status.get();
            String body = code == 200
                    ? "{\"choices\":[{\"message\":{\"content\":\"backup-answer\"}}],\"usage\":{\"prompt_tokens\":1,\"completion_tokens\":1}}"
                    : "{\"error\":{\"message\":\"upstream rejected\"}}";
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(code, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.start();
        return server;
    }
}
