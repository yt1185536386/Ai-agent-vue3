import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UpstreamClient } from '../common/upstream-client';

/** 供调用方(ChatService)使用的来源配置视图 */
export interface ProviderConfig {
  key: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  /** 该来源的默认模型(用户未设置时的初始值,取渠道模型列表第一个) */
  model: string;
  /** 是否开启模型服务商自带的联网搜索(如百炼 qwen 系列的 enable_search) */
  enableSearch: boolean;
}

/** 网关 GET /v1/channels 的渠道条目(internal 接口,不含真实地址/密钥) */
interface GatewayChannel {
  channelKey: string;
  name: string;
  enableSearch: boolean;
  supportsTools: boolean;
  models?: string[];
}

/** 启用来源列表的缓存时长(毫秒):避免每次对话都调网关,管理端变更后短延迟生效 */
const PROVIDER_CACHE_TTL = 15_000;

/**
 * 模型来源:统一以 Java model-gateway 的渠道配置为唯一数据源。
 *
 * 读收口(消除分布式单体):本服务不再直读网关侧 channels 表,
 * 改调网关 internal 接口 GET /v1/channels(X-Service-Key 鉴权)。
 *
 * 历史背景:此前 NestJS 自维护 model_providers 表并提供 /v1/admin/models
 * 管理接口,与管理端(ServerManegeUI -> 网关 /api/channels -> channels 表)
 * 是两套互不同步的数据,导致管理端新增渠道后客户端查不到。现已合并:
 * 渠道的增删改只在管理端进行,NestJS 这里只读启用渠道,15s 缓存短延迟生效。
 *
 * baseUrl/apiKey 不下发渠道里的上游真实地址与密钥:客户端流量统一经
 * 网关(MODEL_BASE_URL + 内部服务密钥),用 X-Channel-Key 路由到渠道,
 * 限流/熔断/计量都在网关侧完成。
 */
@Injectable()
export class ModelsService {
  private readonly logger = new Logger(ModelsService.name);
  private providerCache: { at: number; data: ProviderConfig[] } | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly upstream: UpstreamClient,
  ) {}

  /**
   * 启用的来源(网关 internal 接口,status=1 且配置了 channelKey,按优先级排序)。
   * 查询失败时保留旧缓存;进程内还没有任何缓存时抛出,
   * 由 ChatService 回落环境变量兜底(保证首次部署/网关不可用时可用)。
   */
  async enabledProviders(): Promise<ProviderConfig[]> {
    if (
      this.providerCache &&
      Date.now() - this.providerCache.at < PROVIDER_CACHE_TTL
    ) {
      return this.providerCache.data;
    }
    const rows = await this.fetchGatewayChannels();
    // 调用入口统一为 Java model-gateway;上游真实地址/密钥留在网关侧
    const gatewayBaseUrl = (this.config.get<string>('MODEL_BASE_URL') ?? '')
      .replace(/\/+$/, '');
    const serviceKey = this.config.get<string>('MODEL_API_KEY') ?? '';
    const data = rows
      // 跳过非模型渠道(如 amap:仅在 channels 表托管密钥,
      // 经 /v1/channels/{key}/api-key 下发),不注册为模型来源
      .filter((c) => (c.models ?? []).some((m) => !!m))
      .map((c) => ({
        key: c.channelKey,
        name: c.name,
        baseUrl: gatewayBaseUrl,
        apiKey: serviceKey,
        model: (c.models ?? []).find((m) => !!m) ?? '',
        enableSearch: !!c.enableSearch,
      }));
    this.providerCache = { at: Date.now(), data };
    return data;
  }

  /** 调网关 internal 渠道列表;网络/业务失败抛错(缓存与兜底由调用方分层处理) */
  private async fetchGatewayChannels(): Promise<GatewayChannel[]> {
    const base = (this.config.get<string>('MODEL_BASE_URL') ?? '').replace(
      /\/+$/,
      '',
    );
    // MODEL_BASE_URL 形如 http://host:26015/v1(OpenAI 兼容 base),
    // internal 接口挂在该 origin 的 /v1/channels,需剥掉 /v1 后缀防 /v1/v1
    const origin = base.endsWith('/v1') ? base.slice(0, -3) : base;
    const serviceKey = this.config.get<string>('MODEL_API_KEY') ?? '';
    const resp = await this.upstream.fetch(`${origin}/v1/channels`, {
      headers: { 'X-Service-Key': serviceKey },
      timeoutMs: 5_000,
      label: '模型网关渠道查询',
    });
    if (!resp.ok) {
      throw new Error(`网关渠道查询失败: HTTP ${resp.status}`);
    }
    const payload = (await resp.json()) as {
      errCode?: string;
      errMsg?: string;
      data?: GatewayChannel[];
    };
    if (payload.errCode !== '0') {
      throw new Error(`网关渠道查询失败: ${payload.errMsg ?? '未知错误'}`);
    }
    return payload.data ?? [];
  }
}
