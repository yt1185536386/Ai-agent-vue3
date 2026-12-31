/**
 * 并发舱壁(RES-03)。
 *
 * 目标:单一慢接口不能占满连接池拖垮其他接口。
 * 语义:超过并发上限时**立即失败**(不排队),调用方据此快速返回 503,
 * 避免请求无限堆积在内存里形成雪崩。
 */
export class Bulkhead {
  private inFlight = 0;

  constructor(
    /** 最大并发数(<=0 表示不限) */
    readonly limit: number,
    /** 舱壁名称(日志/指标用) */
    readonly name = 'default',
  ) {}

  /** 当前占用 */
  get current(): number {
    return this.inFlight;
  }

  /** 是否有余量 */
  get available(): boolean {
    return this.limit <= 0 || this.inFlight < this.limit;
  }

  /** 尝试占用一个名额;已满返回 false */
  tryAcquire(): boolean {
    if (!this.available) {
      return false;
    }
    this.inFlight += 1;
    return true;
  }

  /** 释放名额 */
  release(): void {
    if (this.inFlight > 0) {
      this.inFlight -= 1;
    }
  }

  /** 包裹一次调用:舱壁满则抛出调用方给定的错误 */
  async run<T>(fn: () => Promise<T>, onFull: () => Error): Promise<T> {
    if (!this.tryAcquire()) {
      throw onFull();
    }
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}
