import type { ConfigService } from '@nestjs/config';

/**
 * 环境变量读取与校验(集中收敛,避免各处散落的 Number()/parseInt 静默兜底)。
 * 所有取值都带默认值与范围校验,非法值回落到默认值并由调用方决定是否告警。
 */

export function envString(
  config: ConfigService,
  key: string,
  fallback = '',
): string {
  const value = config.get<string>(key);
  return value === undefined || value === null ? fallback : String(value);
}

export function envBool(
  config: ConfigService,
  key: string,
  fallback = false,
): boolean {
  const value = config.get<string>(key);
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

export interface IntRange {
  min?: number;
  max?: number;
}

export function envInt(
  config: ConfigService,
  key: string,
  fallback: number,
  range: IntRange = {},
): number {
  const raw = config.get<string>(key);
  const parsed = raw === undefined || raw === null ? NaN : Number(raw);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  const value = Math.trunc(parsed);
  if (range.min !== undefined && value < range.min) {
    return fallback;
  }
  if (range.max !== undefined && value > range.max) {
    return fallback;
  }
  return value;
}

export function envList(config: ConfigService, key: string): string[] {
  return envString(config, key)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 解析时长:支持 "15m" / "30d" / "12h" / "500ms" 或纯数字(毫秒) */
export function parseDurationMs(
  value: string | undefined,
  fallbackMs: number,
): number {
  if (!value) {
    return fallbackMs;
  }
  const text = value.trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)?$/.exec(text);
  if (!match) {
    return fallbackMs;
  }
  const amount = Number(match[1]);
  const unit = match[2] ?? 'ms';
  const factor: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
    w: 604_800_000,
  };
  return Math.round(amount * factor[unit]);
}

export function envDurationMs(
  config: ConfigService,
  key: string,
  fallbackMs: number,
): number {
  return parseDurationMs(config.get<string>(key), fallbackMs);
}

/** ±ratio 随机抖动(TTL-01):避免大量缓存同时到期造成击穿 */
export function jitter(value: number, ratio = 0.1): number {
  const delta = value * ratio * (Math.random() * 2 - 1);
  return Math.max(1, Math.round(value + delta));
}
