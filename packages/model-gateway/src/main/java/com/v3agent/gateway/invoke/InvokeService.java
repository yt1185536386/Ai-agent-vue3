package com.v3agent.gateway.invoke;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.v3agent.gateway.access.InvokeAccessService;
import com.v3agent.gateway.adapter.ProviderAdapter;
import com.v3agent.gateway.adapter.ProviderAdapterRegistry;
import com.v3agent.gateway.adapter.ProviderFailure;
import com.v3agent.gateway.adapter.StreamNormalizer;
import com.v3agent.gateway.adapter.TokenUsage;
import com.v3agent.gateway.auth.CurrentUser;
import com.v3agent.gateway.client.UpstreamClient;
import com.v3agent.gateway.common.BizException;
import com.v3agent.gateway.metering.InvocationMetering;
import com.v3agent.gateway.repo.ChannelEntity;
import com.v3agent.gateway.repo.ChannelService;
import com.v3agent.gateway.routing.ModelEndpoint;
import com.v3agent.gateway.routing.ModelRouter;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * 调用编排:接入检查 -> 路由候选 -> 协议适配 -> 实例调用 -> 统一计量。
 * 本类不实现厂商协议、不直接发送 HTTP,也不决定候选渠道的健康状态。
 */
@Slf4j
@Service
public class InvokeService {

    private final InvokeAccessService accessService;
    private final ModelRouter modelRouter;
    private final ProviderAdapterRegistry adapterRegistry;
    private final UpstreamClient upstreamClient;
    private final InvocationMetering metering;
    private final ChannelService channelService;
    private final int disconnectGraceBytes;
    private final ObjectMapper mapper = new ObjectMapper();

    public InvokeService(InvokeAccessService accessService,
                         ModelRouter modelRouter,
                         ProviderAdapterRegistry adapterRegistry,
                         UpstreamClient upstreamClient,
                         InvocationMetering metering,
                         ChannelService channelService,
                         @Value("${gateway.invoke.disconnect-grace-bytes:65536}") int disconnectGraceBytes) {
        this.accessService = accessService;
        this.modelRouter = modelRouter;
        this.adapterRegistry = adapterRegistry;
        this.upstreamClient = upstreamClient;
        this.metering = metering;
        this.channelService = channelService;
        this.disconnectGraceBytes = disconnectGraceBytes;
    }

    // ---------- 非流式 chat completions ----------

    public JsonNode chatCompletions(CurrentUser user, ObjectNode payload, String channelKey) {
        String model = accessService.check(user, payload);
        List<ModelEndpoint> candidates = modelRouter.selectCandidates(model, channelKey);

        for (int i = 0; i < candidates.size(); i++) {
            ModelEndpoint endpoint = candidates.get(i);
            ChannelEntity channel = endpoint.channel();
            ProviderAdapter adapter = adapterRegistry.require(channel);
            long start = System.currentTimeMillis();
            InvokeLogEntity logRow = metering.newLog(user, channel, model);
            InvocationMetering.Reservation tpm = null;
            boolean upstreamAccepted = false;
            try {
                accessService.checkChannel(channel);
                tpm = metering.reserve(channel, user, metering.estimateChatRequest(payload));
                ObjectNode body = payload.deepCopy();
                metering.captureRoute(body, logRow);
                JsonNode upstreamResponse = upstreamClient.execute(endpoint, adapter.chatRequest(endpoint, body));
                upstreamAccepted = true;
                JsonNode response = adapter.chatResponse(endpoint, upstreamResponse);
                TokenUsage usage = adapter.chatUsage(response);
                if (usage.isEmpty()) {
                    usage = new TokenUsage(
                            metering.estimateTokens(body.path("messages").toString()),
                            metering.estimateTokens(response == null ? "" : response.path("choices").toString()));
                }
                modelRouter.recordOutcome(channel, true);
                metering.recordUsage(logRow, tpm, channel, user, usage, true);
                return response;
            } catch (Exception e) {
                metering.release(tpm);
                ProviderFailure failure = adapter.classifyFailure(e);
                logRow.setStatus(0);
                logRow.setErrorMessage(metering.maskError(failure.message()));
                boolean retryable = !upstreamAccepted && failure.retryable();
                if (retryable) {
                    modelRouter.recordOutcome(channel, false);
                }
                if (!retryable || i == candidates.size() - 1) {
                    throw upstreamFailure(e, adapter);
                }
                log.warn("模型调用失败,切换同模型备用渠道:{} -> {},原因:{}",
                        channel.getChannelKey(), candidates.get(i + 1).channel().getChannelKey(), failure.message());
            } finally {
                metering.saveLog(logRow, start);
            }
        }
        throw BizException.serviceUnavailable("没有可用模型渠道");
    }

    // ---------- 流式(SSE)chat completions ----------

    public void chatCompletionsStream(CurrentUser user, ObjectNode payload, String channelKey,
                                      jakarta.servlet.http.HttpServletResponse response) throws IOException {
        String model = accessService.check(user, payload);
        List<ModelEndpoint> candidates = modelRouter.selectCandidates(model, channelKey);

        for (int i = 0; i < candidates.size(); i++) {
            ModelEndpoint endpoint = candidates.get(i);
            ChannelEntity channel = endpoint.channel();
            ProviderAdapter adapter = adapterRegistry.require(channel);
            long start = System.currentTimeMillis();
            InvokeLogEntity logRow = metering.newLog(user, channel, model);
            logRow.setStream(true);
            InvocationMetering.Reservation tpm = null;
            ObjectNode body = payload.deepCopy();
            InputStream upstream;
            StreamNormalizer normalizer;
            try {
                accessService.checkChannel(channel);
                tpm = metering.reserve(channel, user, metering.estimateChatRequest(payload));
                metering.captureRoute(body, logRow);
                normalizer = adapter.streamNormalizer();
                upstream = upstreamClient.executeStream(endpoint, adapter.chatRequest(endpoint, body));
            } catch (Exception e) {
                metering.release(tpm);
                ProviderFailure failure = adapter.classifyFailure(e);
                logRow.setStatus(0);
                logRow.setErrorMessage(metering.maskError(failure.message()));
                if (failure.retryable()) {
                    modelRouter.recordOutcome(channel, false);
                }
                metering.saveLog(logRow, start);
                if (!failure.retryable() || i == candidates.size() - 1) {
                    throw upstreamFailure(e, adapter);
                }
                log.warn("流式模型连接失败,切换同模型备用渠道:{} -> {},原因:{}",
                        channel.getChannelKey(), candidates.get(i + 1).channel().getChannelKey(), failure.message());
                continue;
            }

            // 只有上游成功且尚未向客户端输出时才允许切换;一旦出字绝不跨渠道重放。
            response.setStatus(200);
            response.setContentType(MediaType.TEXT_EVENT_STREAM_VALUE);
            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
            response.setHeader("Cache-Control", "no-cache");
            response.setHeader("X-Accel-Buffering", "no");
            response.flushBuffer();
            teeStream(upstream, response.getOutputStream(), body, logRow, channel, user, tpm, start, normalizer);
            return;
        }
    }

    /** 实例层提供原始流,适配层负责归一化与 usage,编排层只负责背压、断开和计量。 */
    private void teeStream(InputStream in, OutputStream out, ObjectNode requestBody,
                           InvokeLogEntity logRow, ChannelEntity channel, CurrentUser user,
                           InvocationMetering.Reservation tpm, long start,
                           StreamNormalizer normalizer) throws IOException {
        boolean clientAlive = true;
        long bytesAfterDisconnect = 0;
        byte[] buf = new byte[8192];
        try (in) {
            int n;
            while ((n = in.read(buf)) != -1) {
                byte[] normalized = normalizer.onChunk(buf, n);
                if (clientAlive) {
                    try {
                        out.write(normalized);
                        out.flush();
                    } catch (IOException e) {
                        clientAlive = false;
                    }
                } else {
                    bytesAfterDisconnect += n;
                    if (bytesAfterDisconnect > disconnectGraceBytes) {
                        logRow.setErrorMessage(metering.maskError("客户端断开,超宽限量主动中断上游"));
                        break;
                    }
                }
            }
            if (clientAlive) {
                out.write(normalizer.onComplete());
                out.flush();
            }
        } catch (IOException e) {
            // 流中断拿不到可靠 usage,退还全部预扣;响应已提交,不能再 Fallback。
            metering.release(tpm);
            logRow.setStatus(0);
            logRow.setErrorMessage(metering.maskError("流式读取中断: " + e.getMessage()));
            modelRouter.recordOutcome(channel, false);
            metering.saveLog(logRow, start);
            throw e;
        }
        TokenUsage usage = normalizer.usage();
        if (usage.isEmpty()) {
            usage = new TokenUsage(
                    metering.estimateTokens(requestBody.path("messages").toString()),
                    metering.estimateTokens(normalizer.completionText()));
        }
        if (!clientAlive && logRow.getErrorMessage() == null) {
            logRow.setErrorMessage("客户端中途断开");
        }
        modelRouter.recordOutcome(channel, true);
        metering.recordUsage(logRow, tpm, channel, user, usage, clientAlive);
        metering.saveLog(logRow, start);
    }

    // ---------- embeddings / models ----------

    public JsonNode embeddings(CurrentUser user, ObjectNode payload, String channelKey) {
        String model = accessService.check(user, payload);
        ModelEndpoint endpoint = modelRouter.selectCandidates(model, channelKey).getFirst();
        ChannelEntity channel = endpoint.channel();
        ProviderAdapter adapter = adapterRegistry.require(channel);
        accessService.checkChannel(channel);
        InvocationMetering.Reservation tpm = metering.reserve(
                channel, user, metering.estimateTokens(payload.path("input").toString()));

        long start = System.currentTimeMillis();
        InvokeLogEntity logRow = metering.newLog(user, channel, model);
        try {
            JsonNode upstreamResponse = upstreamClient.execute(endpoint, adapter.embeddingsRequest(endpoint, payload));
            JsonNode response = adapter.embeddingsResponse(endpoint, upstreamResponse);
            TokenUsage usage = adapter.embeddingUsage(response);
            if (usage.isEmpty()) {
                usage = new TokenUsage(metering.estimateTokens(payload.path("input").toString()), 0);
            }
            modelRouter.recordOutcome(channel, true);
            metering.recordUsage(logRow, tpm, channel, user, usage, true);
            return response;
        } catch (Exception e) {
            metering.release(tpm);
            ProviderFailure failure = adapter.classifyFailure(e);
            logRow.setStatus(0);
            logRow.setErrorMessage(metering.maskError(failure.message()));
            if (failure.retryable()) {
                modelRouter.recordOutcome(channel, false);
            }
            throw upstreamFailure(e, adapter);
        } finally {
            metering.saveLog(logRow, start);
        }
    }

    public JsonNode listModels(String channelKey) {
        if (channelKey != null && !channelKey.isBlank()) {
            ChannelEntity channel = channelService.findEnabledByKey(channelKey);
            ModelEndpoint endpoint = new ModelEndpoint(channel, null);
            ProviderAdapter adapter = adapterRegistry.require(channel);
            try {
                JsonNode upstreamResponse = upstreamClient.execute(endpoint, adapter.modelsRequest(endpoint));
                return adapter.modelsResponse(endpoint, upstreamResponse);
            } catch (Exception e) {
                throw BizException.badRequest("查询模型列表失败 [" + channel.getName() + "]: " + e.getMessage());
            }
        }
        ObjectNode result = mapper.createObjectNode();
        result.put("object", "list");
        ArrayNode data = result.putArray("data");
        for (ChannelEntity channel : channelService.listEnabled()) {
            for (String model : ChannelService.parseModels(channel.getModels())) {
                ObjectNode node = data.addObject();
                node.put("id", model);
                node.put("object", "model");
                node.put("owned_by", channel.getProvider());
            }
        }
        return result;
    }

    static boolean isRetryable(Throwable error) {
        return ProviderFailure.from(error).retryable();
    }

    private BizException upstreamFailure(Throwable error, ProviderAdapter adapter) {
        if (error instanceof BizException e) {
            return e;
        }
        ProviderFailure failure = adapter.classifyFailure(error);
        return new BizException(failure.httpStatus(), failure.httpStatus(),
                "模型调用失败: " + metering.maskError(failure.message()));
    }
}
