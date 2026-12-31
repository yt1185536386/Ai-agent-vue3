import { randomBytes, randomUUID } from 'node:crypto';

/**
 * 轻量链路追踪(OBS-01)。
 *
 * 说明:本仓库不引入 OpenTelemetry SDK(依赖不可离线安装),
 * 改为实现 W3C Trace Context 的最小子集:
 * - 解析/生成 `traceparent` 头(版本 00,trace-id 32 hex,span-id 16 hex);
 * - 请求入口生成 traceId 并写回响应头,供前端与上游串联;
 * - 上游调用时透传 traceparent,形成 NestJS → ai-service → model-gateway 的链路。
 */

export interface TraceContext {
  /** 32 位十六进制,全链路一致 */
  traceId: string;
  /** 16 位十六进制,单跳唯一 */
  spanId: string;
  /** 是否采样 */
  sampled: boolean;
}

const TRACEPARENT_RE =
  /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/** 生成新的 traceId(32 hex) */
export function newTraceId(): string {
  return randomBytes(16).toString('hex');
}

/** 生成新的 spanId(16 hex) */
export function newSpanId(): string {
  return randomBytes(8).toString('hex');
}

/** 从 traceparent 头解析 traceId / spanId;格式非法返回 null */
export function parseTraceparent(
  header: string | undefined | null,
): { traceId: string; spanId: string; sampled: boolean } | null {
  if (!header || typeof header !== 'string') {
    return null;
  }
  const match = TRACEPARENT_RE.exec(header.trim().toLowerCase());
  if (!match) {
    return null;
  }
  const [, version, traceId, spanId, flags] = match;
  // 全零 trace-id / span-id 视为非法
  if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) {
    return null;
  }
  if (version === 'ff') {
    return null;
  }
  return {
    traceId,
    spanId,
    sampled: (parseInt(flags, 16) & 0x01) === 0x01,
  };
}

/**
 * 构造本跳的 traceparent:
 * 继承上游 traceId,spanId 换成本跳新值。
 */
export function buildTraceparent(incoming: string | undefined | null): {
  traceparent: string;
  traceId: string;
  spanId: string;
  sampled: boolean;
} {
  const parsed = parseTraceparent(incoming);
  const traceId = parsed?.traceId ?? newTraceId();
  const spanId = newSpanId();
  const sampled = parsed?.sampled ?? true;
  return {
    traceparent: `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`,
    traceId,
    spanId,
    sampled,
  };
}

/** 请求级链路 ID(不依赖 traceparent 的场景使用) */
export function newRequestTraceId(): string {
  return randomUUID().replace(/-/g, '');
}
