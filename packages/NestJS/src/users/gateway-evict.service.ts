import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UpstreamClient } from '../common/upstream-client';

/**
 * 网关鉴权快照缓存失效通知(推模式):
 * 权限/用户写操作后经 invalidateAuthCache() 触发,通知 model-gateway
 * 清除对应用户的鉴权快照缓存,使封禁/改权限/改密实时生效,
 * 不必等网关侧 60s TTL 自然过期。
 *
 * fire-and-forget:推送失败(网关未启动/超时)仅记日志,绝不影响写操作本身;
 * 该场景由网关侧 TTL 兜底,最终一致(最迟 60s 收敛)。
 */
@Injectable()
export class GatewayEvictService {
  constructor(
    private readonly config: ConfigService,
    private readonly upstream: UpstreamClient,
  ) {}

  /** 通知网关清除鉴权快照缓存;userId 为空表示全量失效 */
  notifyEvict(userId?: string): void {
    // 与 admin-proxy 同一网关地址配置(未配置时用同一默认值)
    const baseUrl =
      this.config.get<string>('MODEL_GATEWAY_URL') ?? 'http://localhost:26015';
    const serviceKey = this.config.get<string>('NESTJS_SERVICE_KEY');
    if (!serviceKey) {
      return;
    }
    const body = userId ? { userId } : { all: true };
    // fire-and-forget:不 await,失败由 UpstreamClient 记录,网关侧 TTL 兜底
    void this.upstream
      .fetch(`${baseUrl.replace(/\/+$/, '')}/internal/auth/evict`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Service-Key': serviceKey,
        },
        body: JSON.stringify(body),
        timeoutMs: 2_000,
        label: '模型网关鉴权缓存失效',
      })
      .catch(() => undefined);
  }
}
