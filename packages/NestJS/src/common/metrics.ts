import { Injectable, Logger } from '@nestjs/common';

/**
 * 轻量 Prometheus 指标(OBS-01)。
 *
 * 说明:不引入 prom-client(依赖不可离线安装),手写文本暴露格式:
 ```
 # HELP nestjs_http_requests_total HTTP 请求总数
 # TYPE nestjs_http_requests_total counter
 nestjs_http_requests_total{method="GET",route="/health",status="200"} 12
 ```
 * 指标清单:
 * - nestjs_http_requests_total{method,route,status}   请求总数(429/5xx 可直接聚合)
 * - nestjs_http_request_duration_ms{method,route}       请求耗时直方图(P50/P95/P99)
 * - nestjs_http_request_duration_p{quantile,route}       近窗口分位数(滚动窗口)
 * - nestjs_upstream_requests_total{upstream,outcome}     上游调用结果
 * - nestjs_upstream_duration_ms{upstream}                上游耗时直方图
 * - nestjs_circuit_breaker_state{upstream}                熔断状态(0=CLOSED 0.5=HALF_OPEN 1=OPEN)
 * - nestjs_rate_limit_degraded_total                     限流降级次数
 * - nestjs_rate_limit_rejected_total{scope}              限流拒绝次数
 * - nestjs_auth_events_total{event}                      认证事件
 * - nestjs_audit_failures_total                          审计写入失败次数
 * - nestjs_bulkhead_rejected_total{scope}                并发舱壁拒绝次数
 */

type Labels = Record<string, string>;

interface MetricFamily {
  name: string;
  help: string;
  type: 'counter' | 'gauge' | 'histogram';
  values: Map<string, { labels: Labels; value: number }>;
  /** 直方图专用:labelKey → 桶计数与 sum/count */
  buckets?: Map<
    string,
    { labels: Labels; counts: number[]; sum: number; count: number }
  >;
}

const DEFAULT_BUCKETS = [
  5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000,
];

/** 滚动窗口内保留的样本数(用于分位数估算) */
const ROLLING_WINDOW_SIZE = 2048;

function labelKey(labels: Labels): string {
  const keys = Object.keys(labels).sort();
  if (!keys.length) {
    return '';
  }
  return keys.map((k) => `${k}=${JSON.stringify(labels[k])}`).join(',');
}

function escapeLabel(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/"/g, '\\"');
}

function renderLabels(labels: Labels): string {
  const keys = Object.keys(labels).sort();
  if (!keys.length) {
    return '';
  }
  const parts = keys.map((k) => `${k}="${escapeLabel(String(labels[k]))}"`);
  return `{${parts.join(',')}}`;
}

@Injectable()
export class MetricsService {
  private readonly logger = new Logger(MetricsService.name);
  private readonly families = new Map<string, MetricFamily>();
  /** route → 最近耗时样本(环形缓冲),用于分位数估算 */
  private readonly rolling = new Map<string, number[]>();

  private family(
    name: string,
    type: MetricFamily['type'],
    help: string,
  ): MetricFamily {
    let family = this.families.get(name);
    if (!family) {
      family = { name, help, type, values: new Map() };
      this.families.set(name, family);
    }
    return family;
  }

  /** 计数器 +1 */
  increment(name: string, labels: Labels = {}, help = ''): void {
    const family = this.family(name, 'counter', help);
    const key = labelKey(labels);
    const current = family.values.get(key);
    if (current) {
      current.value += 1;
      return;
    }
    family.values.set(key, { labels, value: 1 });
  }

  /** 计数器 +N */
  add(name: string, delta: number, labels: Labels = {}, help = ''): void {
    const family = this.family(name, 'counter', help);
    const key = labelKey(labels);
    const current = family.values.get(key);
    if (current) {
      current.value += delta;
      return;
    }
    family.values.set(key, { labels, value: delta });
  }

  /** 仪表盘(瞬时值) */
  setGauge(
    name: string,
    value: number,
    labels: Labels = {},
    help = '',
  ): void {
    const family = this.family(name, 'gauge', help);
    family.values.set(labelKey(labels), { labels, value });
  }

  /** 直方图观测值(同时写入滚动窗口用于分位数) */
  observe(
    name: string,
    value: number,
    labels: Labels = {},
    help = '',
    buckets: number[] = DEFAULT_BUCKETS,
  ): void {
    const family = this.family(name, 'histogram', help);
    if (!family.buckets) {
      family.buckets = new Map();
    }
    const key = labelKey(labels);
    let entry = family.buckets.get(key);
    if (!entry) {
      entry = {
        labels,
        counts: new Array(buckets.length).fill(0),
        sum: 0,
        count: 0,
      };
      family.buckets.set(key, entry);
    }
    for (let i = 0; i < buckets.length; i++) {
      if (value <= buckets[i]) {
        entry.counts[i] += 1;
      }
    }
    entry.sum += value;
    entry.count += 1;
  }

  /** 记录一次 HTTP 请求(计数 + 耗时) */
  recordHttpRequest(
    method: string,
    route: string,
    status: number,
    durationMs: number,
  ): void {
    this.increment(
      'nestjs_http_requests_total',
      { method, route, status: String(status) },
      'HTTP 请求总数',
    );
    this.observe(
      'nestjs_http_request_duration_ms',
      durationMs,
      { method, route },
      'HTTP 请求耗时(毫秒)',
    );
    this.pushRolling(route, durationMs);
  }

  private pushRolling(route: string, value: number): void {
    let samples = this.rolling.get(route);
    if (!samples) {
      samples = [];
      this.rolling.set(route, samples);
    }
    samples.push(value);
    if (samples.length > ROLLING_WINDOW_SIZE) {
      samples.splice(0, samples.length - ROLLING_WINDOW_SIZE);
    }
  }

  /** 渲染 Prometheus 文本格式 */
  render(): string {
    const lines: string[] = [];
    for (const family of this.families.values()) {
      lines.push(`# HELP ${family.name} ${family.help}`);
      lines.push(`# TYPE ${family.name} ${family.type}`);
      if (family.type === 'histogram') {
        if (!family.buckets) continue;
        for (const entry of family.buckets.values()) {
          for (let i = 0; i < DEFAULT_BUCKETS.length; i++) {
            lines.push(
              `${family.name}_bucket${renderLabels({
                ...entry.labels,
                le: String(DEFAULT_BUCKETS[i]),
              })} ${entry.counts[i]}`,
            );
          }
          lines.push(
            `${family.name}_bucket${renderLabels({
              ...entry.labels,
              le: '+Inf',
            })} ${entry.count}`,
          );
          lines.push(
            `${family.name}_sum${renderLabels(entry.labels)} ${entry.sum}`,
          );
          lines.push(
            `${family.name}_count${renderLabels(entry.labels)} ${entry.count}`,
          );
        }
        continue;
      }
      for (const entry of family.values.values()) {
        lines.push(
          `${family.name}${renderLabels(entry.labels)} ${entry.value}`,
        );
      }
    }
    // 滚动分位数(summary 风格)
    const quantiles: Array<[string, number]> = [
      ['0.5', 0.5],
      ['0.95', 0.95],
      ['0.99', 0.99],
    ];
    if (this.rolling.size) {
      lines.push(
        '# HELP nestjs_http_request_duration_p HTTP 请求耗时分位数(滚动窗口)',
      );
      lines.push('# TYPE nestjs_http_request_duration_p gauge');
      for (const [route, samples] of this.rolling) {
        const sorted = [...samples].sort((a, b) => a - b);
        for (const [label, q] of quantiles) {
          const idx = Math.min(
            sorted.length - 1,
            Math.max(0, Math.ceil(q * sorted.length) - 1),
          );
          const value = sorted.length ? sorted[idx] : 0;
          lines.push(
            `nestjs_http_request_duration_p${renderLabels({
              route,
              quantile: label,
            })} ${value}`,
          );
        }
      }
    }
    return `${lines.join('\n')}\n`;
  }

  /** 当前指标快照(供健康检查/调试用) */
  snapshot(): { families: number; rollingRoutes: number } {
    return {
      families: this.families.size,
      rollingRoutes: this.rolling.size,
    };
  }

  /** 记录一次上游调用结果 */
  recordUpstream(
    upstream: string,
    outcome: 'success' | 'timeout' | 'error' | 'circuit_open',
    durationMs: number,
  ): void {
    this.increment(
      'nestjs_upstream_requests_total',
      { upstream, outcome },
      '上游调用结果总数',
    );
    this.observe(
      'nestjs_upstream_duration_ms',
      durationMs,
      { upstream },
      '上游调用耗时(毫秒)',
    );
  }

  /** 熔断状态变更 */
  setCircuitState(
    upstream: string,
    state: 'CLOSED' | 'HALF_OPEN' | 'OPEN',
  ): void {
    const value = state === 'OPEN' ? 1 : state === 'HALF_OPEN' ? 0.5 : 0;
    this.setGauge(
      'nestjs_circuit_breaker_state',
      value,
      { upstream },
      '熔断状态(0=CLOSED 0.5=HALF_OPEN 1=OPEN)',
    );
    this.logger.warn(`熔断器状态变更 upstream=${upstream} state=${state}`);
  }
}
