package com.v3agent.gateway.repo;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.v3agent.gateway.adapter.ProviderAdapter;
import com.v3agent.gateway.adapter.ProviderAdapterRegistry;
import com.v3agent.gateway.client.UpstreamClient;
import com.v3agent.gateway.common.BizException;
import com.v3agent.gateway.crypto.ApiKeyEncryptionService;
import com.v3agent.gateway.routing.ModelEndpoint;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

@Service
@RequiredArgsConstructor
public class ChannelService {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final ChannelRepository channelRepository;
    private final ApiKeyEncryptionService encryptionService;
    private final ProviderAdapterRegistry adapterRegistry;
    private final UpstreamClient upstreamClient;

    public List<ChannelEntity> listAll() {
        return channelRepository.findAll().stream()
                .sorted(Comparator.comparing(ChannelEntity::getPriority))
                .map(this::decrypt)
                .toList();
    }

    public ChannelEntity findById(String id) {
        return decrypt(channelRepository.findById(id)
                .orElseThrow(() -> BizException.notFound("渠道不存在")));
    }

    /** 启用的渠道,按优先级排序(模型调用调度用) */
    public List<ChannelEntity> listEnabled() {
        return channelRepository.findByStatusOrderByPriorityAsc(1).stream()
                .map(this::decrypt)
                .toList();
    }

    /** 找出支持指定模型的启用渠道 */
    public List<ChannelEntity> findForModel(String model) {
        return listEnabled().stream()
                .filter(c -> parseModels(c.getModels()).contains(model))
                .toList();
    }

    /** 按渠道 key 查找(X-Channel-Key 头指定),要求渠道启用 */
    public ChannelEntity findEnabledByKey(String channelKey) {
        ChannelEntity c = decrypt(channelRepository.findByChannelKey(channelKey)
                .orElseThrow(() -> BizException.notFound("渠道不存在: " + channelKey)));
        if (!Integer.valueOf(1).equals(c.getStatus())) {
            throw BizException.badRequest("渠道已禁用: " + channelKey);
        }
        return c;
    }

    @Transactional
    public ChannelEntity create(ChannelRequest req) {
        ChannelEntity c = new ChannelEntity();
        apply(c, req);
        return channelRepository.save(c);
    }

    @Transactional
    public ChannelEntity update(String id, ChannelRequest req) {
        ChannelEntity c = findRaw(id);
        apply(c, req);
        return channelRepository.save(c);
    }

    @Transactional
    public ChannelEntity changeStatus(String id, int status) {
        ChannelEntity c = findRaw(id);
        c.setStatus(status);
        return channelRepository.save(c);
    }

    @Transactional
    public void delete(String id) {
        channelRepository.delete(findRaw(id));
    }

    /** 不解密的原始查询(changeStatus/delete 等不接触 apiKey 的路径用,避免无谓解密) */
    private ChannelEntity findRaw(String id) {
        return channelRepository.findById(id)
                .orElseThrow(() -> BizException.notFound("渠道不存在"));
    }

    /**
     * 把实体 apiKey 从加密存储态还原为明文,返回脱离持久化上下文的副本。
     * 必须拷贝:直接改 JPA 托管实体字段会被 dirty checking 在事务提交时把明文 flush 回库。
     */
    private ChannelEntity decrypt(ChannelEntity c) {
        String key = c.getApiKey();
        if (!encryptionService.isEncrypted(key)) {
            return c;
        }
        ChannelEntity copy = new ChannelEntity();
        copy.setId(c.getId());
        copy.setName(c.getName());
        copy.setChannelKey(c.getChannelKey());
        copy.setProvider(c.getProvider());
        copy.setUpstreamFormat(c.getUpstreamFormat());
        copy.setAuthType(c.getAuthType());
        copy.setBaseUrl(c.getBaseUrl());
        copy.setApiKey(encryptionService.decrypt(key));
        copy.setModels(c.getModels());
        copy.setEnableSearch(c.getEnableSearch());
        copy.setSupportsTools(c.getSupportsTools());
        copy.setPriority(c.getPriority());
        copy.setStatus(c.getStatus());
        copy.setPriceInputPerMillion(c.getPriceInputPerMillion());
        copy.setPriceOutputPerMillion(c.getPriceOutputPerMillion());
        copy.setRemark(c.getRemark());
        copy.setCreatedAt(c.getCreatedAt());
        copy.setUpdatedAt(c.getUpdatedAt());
        return copy;
    }

    private void apply(ChannelEntity c, ChannelRequest req) {
        c.setName(req.name());
        c.setChannelKey(req.channelKey() == null || req.channelKey().isBlank() ? null : req.channelKey().trim());
        c.setProvider(req.provider());
        String upstreamFormat = req.upstreamFormat() == null || req.upstreamFormat().isBlank()
                ? "openai" : req.upstreamFormat().trim();
        // 保存时即校验协议,避免配置错误直到真实调用才暴露。
        adapterRegistry.require(upstreamFormat);
        c.setUpstreamFormat(upstreamFormat);
        c.setAuthType(req.authType() == null || req.authType().isBlank()
                ? ChannelAuth.BEARER : req.authType().trim());
        c.setBaseUrl(req.baseUrl().replaceAll("/+$", ""));
        // 入库前加密(幂等:已是密文不重复加密;未配置主密钥时保持明文并告警)
        c.setApiKey(encryptionService.encrypt(req.apiKey()));
        c.setModels(writeModels(req.models()));
        c.setEnableSearch(Boolean.TRUE.equals(req.enableSearch()));
        c.setSupportsTools(Boolean.TRUE.equals(req.supportsTools()));
        c.setPriority(req.priority() == null ? 10 : req.priority());
        c.setStatus(req.status() == null ? 1 : req.status());
        // 计费单价(元/百万 token):不传保持原值(编辑场景)或 0(新建)
        if (req.priceInputPerMillion() != null) {
            c.setPriceInputPerMillion(req.priceInputPerMillion());
        }
        if (req.priceOutputPerMillion() != null) {
            c.setPriceOutputPerMillion(req.priceOutputPerMillion());
        }
        c.setRemark(req.remark());
    }

    public static List<String> parseModels(String json) {
        try {
            return MAPPER.readValue(json, new TypeReference<>() {});
        } catch (Exception e) {
            return List.of();
        }
    }

    /**
     * 通过当前协议的适配器获取模型列表,返回值统一为 OpenAI data[].id 结构。
     * 实例层复用正式调用的认证与连接逻辑,避免管理端另写一套厂商请求。
     */
    public List<String> fetchModels(String baseUrl, String apiKey, String authType, String upstreamFormat) {
        ChannelEntity probe = new ChannelEntity();
        probe.setBaseUrl(baseUrl.replaceAll("/+$", ""));
        probe.setApiKey(apiKey);
        probe.setAuthType(authType);
        probe.setUpstreamFormat(upstreamFormat == null || upstreamFormat.isBlank() ? "openai" : upstreamFormat);
        ProviderAdapter adapter = adapterRegistry.require(probe);
        ModelEndpoint endpoint = new ModelEndpoint(probe, null);
        JsonNode resp;
        try {
            JsonNode upstreamResponse = upstreamClient.execute(endpoint, adapter.modelsRequest(endpoint));
            resp = adapter.modelsResponse(endpoint, upstreamResponse);
        } catch (BizException e) {
            throw e;
        } catch (Exception e) {
            throw BizException.badRequest("调用上游模型列表失败: " + e.getMessage());
        }
        List<String> models = new ArrayList<>();
        if (resp != null && resp.path("data").isArray()) {
            for (JsonNode m : resp.path("data")) {
                String id = m.path("id").asText(null);
                if (id != null && !id.isBlank()) {
                    models.add(id);
                }
            }
        }
        if (models.isEmpty()) {
            throw BizException.badRequest("上游未返回可识别的模型列表(适配后应为 data[].id)");
        }
        return models;
    }

    private static String writeModels(List<String> models) {
        try {
            return MAPPER.writeValueAsString(models);
        } catch (Exception e) {
            throw BizException.badRequest("模型列表格式错误");
        }
    }
}
