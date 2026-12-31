package com.v3agent.gateway.client;

import com.v3agent.gateway.adapter.ProviderRequest;
import com.v3agent.gateway.repo.ChannelAuth;
import com.v3agent.gateway.repo.ChannelEntity;
import com.v3agent.gateway.routing.ModelEndpoint;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;

/**
 * 实例层:执行一个模型端点的真实 HTTP/SSE 调用。
 * 只处理地址、认证、超时和连接,不选择备用渠道,也不理解厂商报文。
 */
@Component
public class UpstreamClient {

    private final RestClient restClient;
    private final HttpClient streamHttpClient;

    public UpstreamClient(@Value("${gateway.invoke.connect-timeout-ms}") int connectTimeoutMs,
                          @Value("${gateway.invoke.read-timeout-ms}") int readTimeoutMs) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofMillis(connectTimeoutMs));
        factory.setReadTimeout(Duration.ofMillis(readTimeoutMs));
        this.restClient = RestClient.builder().requestFactory(factory).build();
        // 长 SSE 流不设置整体读取超时,连接超时就绪后由流本身持续产出。
        this.streamHttpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofMillis(connectTimeoutMs))
                .build();
    }

    public com.fasterxml.jackson.databind.JsonNode execute(ModelEndpoint endpoint, ProviderRequest request) {
        ChannelEntity channel = endpoint.channel();
        String uri = ChannelAuth.authUri(channel.getBaseUrl() + request.path(), channel);
        try {
            RestClient.RequestHeadersSpec<?> spec;
            if (request.method() == ProviderRequest.Method.GET) {
                var builder = restClient.get().uri(uri);
                request.headers().forEach(builder::header);
                spec = builder;
            } else {
                var builder = restClient.post().uri(uri).contentType(MediaType.APPLICATION_JSON);
                request.headers().forEach(builder::header);
                spec = builder.body(request.body());
            }
            return ChannelAuth.apply(spec, channel).retrieve().body(com.fasterxml.jackson.databind.JsonNode.class);
        } catch (RestClientResponseException e) {
            throw new UpstreamException(e.getStatusCode().value(), e.getResponseBodyAsString());
        }
    }

    /** 返回尚未消费的原始流;非 2xx 在调用方提交客户端响应前抛出。 */
    public InputStream executeStream(ModelEndpoint endpoint, ProviderRequest request) {
        ChannelEntity channel = endpoint.channel();
        String uri = ChannelAuth.authUri(channel.getBaseUrl() + request.path(), channel);
        HttpRequest.Builder builder = HttpRequest.newBuilder()
                .uri(URI.create(uri))
                .header("Accept", "text/event-stream");
        request.headers().forEach(builder::header);
        if (request.method() == ProviderRequest.Method.GET) {
            builder.GET();
        } else {
            builder.header("Content-Type", MediaType.APPLICATION_JSON_VALUE)
                    .POST(HttpRequest.BodyPublishers.ofString(
                            request.body().toString(), StandardCharsets.UTF_8));
        }
        try {
            HttpResponse<InputStream> response = streamHttpClient.send(
                    ChannelAuth.apply(builder, channel).build(), HttpResponse.BodyHandlers.ofInputStream());
            if (response.statusCode() != 200) {
                String errorBody;
                try (InputStream errorStream = response.body()) {
                    errorBody = new String(errorStream.readAllBytes(), StandardCharsets.UTF_8);
                }
                throw new UpstreamException(response.statusCode(), errorBody);
            }
            return response.body();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("上游流式调用已中断", e);
        } catch (IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }
}
