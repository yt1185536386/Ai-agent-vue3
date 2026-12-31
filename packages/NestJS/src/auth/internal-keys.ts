import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';

/** 常量时间字符串比较,避免逐字符比较的时序侧信道 */
function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * 内部服务密钥分级匹配(防"一把钥匙走全系统"):
 *
 * INTERNAL_SERVICE_KEYS 为 JSON 映射 {"ai-service":"K1","gateway":"K2"},
 * 每个内部服务持独立密钥调用本服务;泄露一把只暴露该服务的调用面,
 * 轮换也只影响单个服务。返回调用方服务名,不匹配返回 null。
 *
 * 向后兼容:未配置映射时回退 NESTJS_SERVICE_KEY 单密钥(旧部署零改动,
 * 建议尽快切换到分级密钥)。
 */
export function matchInternalService(
  key: string | undefined,
  config: ConfigService,
): string | null {
  if (!key || typeof key !== 'string') {
    return null;
  }
  const raw = config.get<string>('INTERNAL_SERVICE_KEYS') ?? '';
  if (raw.trim()) {
    try {
      const map = JSON.parse(raw) as Record<string, string>;
      for (const [name, k] of Object.entries(map)) {
        if (typeof k === 'string' && k && safeEqual(k, key)) {
          return name;
        }
      }
    } catch {
      // JSON 解析失败不阻断:继续走旧单密钥兼容
    }
  }
  const legacy = config.get<string>('NESTJS_SERVICE_KEY') ?? '';
  if (legacy && safeEqual(legacy, key)) {
    return 'legacy-shared';
  }
  return null;
}
