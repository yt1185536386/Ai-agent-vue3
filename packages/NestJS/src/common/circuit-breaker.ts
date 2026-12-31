import { Logger } from '@nestjs/common';
import { MetricsService } from './metrics';

/**
 * 上游熔断器(RES-01)。
 *
 * 状态机:
 * - CLOSED    : 正常放行;滑动窗口内失败率超阈值 → OPEN
 * - OPEN      : 快速失败(503 + Retry-After),冷却窗口到期 → HALF_OPEN
 * - HALF_OPEN : 只放行少量探测请求;连续成功达阈值 → CLOSED,任一失败 → OPEN
 *
 * 关键点:
 * - 滑动窗口按「最近 N 次调用」统计(而非固定时间段),实现简单且对突发流量反应快;
 * - 最小样本数门槛:低流量时不做判定,避免 1 次失败就熔断;
 * - 半开状态并发探测数受限,防止上游恢复期被瞬时打垮。
 */
export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  /** 熔断器标识(指标与日志用) */
  name: string;
  /** 触发熔断的最小失败数(绝对值) */
  failureThreshold: number;
  /** 触发熔断的失败率(0~1) */
  failureRateThreshold: number;
  /** 滑动窗口容量(最近 N 次调用) */
  windowSize: number;
  /** 判定所需的最小样本数 */
  minimumSamples: number;
  /** OPEN 状态冷却时长(ms) */
  cooldownMs: number;
  /** HALF_OPEN 时允许的并发探测数 */
  halfOpenMaxProbes: number;
  /** HALF_OPEN 状态下连续成功多少次后关闭熔断 */
  halfOpenSuccessThreshold: number;
}

export const DEFAULT_CIRCUIT_OPTIONS: Omit<CircuitBreakerOptions, 'name'> = {
  failureThreshold: 5,
  failureRateThreshold: 0.5,
  windowSize: 20,
  minimumSamples: 10,
  cooldownMs: 30_000,
  halfOpenMaxProbes: 2,
  halfOpenSuccessThreshold: 2,
};

interface WindowEntry {
  at: number;
  ok: boolean;
}

export class CircuitBreaker {
  private readonly logger = new Logger(CircuitBreaker.name);
  private readonly options: CircuitBreakerOptions;
  private readonly window: WindowEntry[] = [];
  private state: CircuitState = 'CLOSED';
  private openedAt = 0;
  private halfOpenProbes = 0;
  private halfOpenSuccesses = 0;

  constructor(
    options: CircuitBreakerOptions,
    private readonly metrics?: MetricsService,
  ) {
    this.options = options;
  }

  get currentState(): CircuitState {
    this.maybeHalfOpen();
    return this.state;
  }

  /** 是否允许发起一次调用 */
  allowRequest(): boolean {
    this.maybeHalfOpen();
    if (this.state === 'OPEN') {
      return false;
    }
    if (this.state === 'HALF_OPEN') {
      if (this.halfOpenProbes >= this.options.halfOpenMaxProbes) {
        return false;
      }
      this.halfOpenProbes += 1;
    }
    return true;
  }

  /** 记录一次成功 */
  recordSuccess(): void {
    this.record(true);
  }

  /** 记录一次失败 */
  recordFailure(): void {
    this.record(false);
  }

  private record(ok: boolean): void {
    const now = Date.now();
    this.window.push({ at: now, ok });
    while (this.window.length > this.options.windowSize) {
      this.window.shift();
    }

    if (this.state === 'HALF_OPEN') {
      if (this.halfOpenProbes > 0) {
        this.halfOpenProbes -= 1;
      }
      if (ok) {
        this.halfOpenSuccesses += 1;
        if (this.halfOpenSuccesses >= this.options.halfOpenSuccessThreshold) {
          this.transition('CLOSED');
          this.window.length = 0;
          this.halfOpenSuccesses = 0;
        }
      } else {
        // 探测失败:立即回到 OPEN,冷却窗口重新计时
        this.transition('OPEN');
        this.openedAt = now;
        this.halfOpenSuccesses = 0;
      }
      return;
    }

    if (this.state !== 'CLOSED') {
      return;
    }
    const total = this.window.length;
    if (total < this.options.minimumSamples) {
      return;
    }
    const failures = this.window.filter((e) => !e.ok).length;
    const rate = failures / total;
    if (
      failures >= this.options.failureThreshold &&
      rate >= this.options.failureRateThreshold
    ) {
      this.transition('OPEN');
      this.openedAt = now;
    }
  }

  /** OPEN 冷却到期 → HALF_OPEN */
  private maybeHalfOpen(): void {
    if (this.state !== 'OPEN') {
      return;
    }
    if (Date.now() - this.openedAt < this.options.cooldownMs) {
      return;
    }
    this.transition('HALF_OPEN');
    this.halfOpenProbes = 0;
    this.halfOpenSuccesses = 0;
  }

  private transition(next: CircuitState): void {
    if (this.state === next) {
      return;
    }
    const previous = this.state;
    this.state = next;
    this.logger.warn(
      `熔断器 ${this.options.name} 状态变更 ${previous} -> ${next}`,
    );
    this.metrics?.setCircuitState(this.options.name, next);
  }

  /** 剩余冷却时间(ms);非 OPEN 状态返回 0 */
  get retryAfterMs(): number {
    if (this.state !== 'OPEN') {
      return 0;
    }
    const remain = this.options.cooldownMs - (Date.now() - this.openedAt);
    return remain > 0 ? remain : 0;
  }

  /** 当前窗口统计(供健康检查展示) */
  stats(): {
    state: CircuitState;
    total: number;
    failures: number;
    failureRate: number;
  } {
    const total = this.window.length;
    const failures = this.window.filter((e) => !e.ok).length;
    return {
      state: this.currentState,
      total,
      failures,
      failureRate: total ? failures / total : 0,
    };
  }

  /** 重置(用于测试/管理端手动恢复) */
  reset(): void {
    this.window.length = 0;
    this.halfOpenProbes = 0;
    this.halfOpenSuccesses = 0;
    this.openedAt = 0;
    this.transition('CLOSED');
  }
}

/**
 * 熔断器注册表:按上游名称管理实例,避免每个调用点各建一个。
 */
export class CircuitBreakerRegistry {
  private readonly breakers = new Map<string, CircuitBreaker>();

  constructor(
    private readonly metrics?: MetricsService,
    private readonly overrides: Partial<CircuitBreakerOptions> = {},
  ) {}

  get(name: string): CircuitBreaker {
    let breaker = this.breakers.get(name);
    if (!breaker) {
      breaker = new CircuitBreaker(
        { ...DEFAULT_CIRCUIT_OPTIONS, ...this.overrides, name },
        this.metrics,
      );
      this.breakers.set(name, breaker);
    }
    return breaker;
  }

  snapshot(): Record<
    string,
    {
      state: CircuitState;
      total: number;
      failures: number;
      failureRate: number;
    }
  > {
    const out: Record<
      string,
      {
        state: CircuitState;
        total: number;
        failures: number;
        failureRate: number;
      }
    > = {};
    for (const [name, breaker] of this.breakers) {
      out[name] = breaker.stats();
    }
    return out;
  }
}
