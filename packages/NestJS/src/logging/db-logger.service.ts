import { ConsoleLogger, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { LogNestjsEntity } from './log-nestjs.entity';

interface BufferedLog {
  level: string;
  context: string;
  message: string;
}

// 全局运行日志:控制台输出保持 NestJS 默认行为不变,同时批量落库到 log_nestjs 表。
// 关键约束:落库失败只写 stderr,绝不向上抛——日志系统不能拖垮业务,更不能递归自我记录。
@Injectable()
export class DbLoggerService extends ConsoleLogger {
  private static readonly FLUSH_INTERVAL_MS = 2000;
  private static readonly MAX_BATCH = 200;
  private static readonly MAX_BUFFER = 5000;

  private buffer: BufferedLog[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushChain: Promise<void> = Promise.resolve();
  private dropped = 0;

  constructor(private readonly dataSource: DataSource) {
    super();
    this.setContext('App');
  }

  onApplicationBootstrap() {
    this.timer = setInterval(
      () => void this.flush(),
      DbLoggerService.FLUSH_INTERVAL_MS,
    );
    // unref:这个定时器不能阻止进程退出
    (this.timer as { unref?: () => void }).unref?.();
  }

  /**
   * 在 TypeORM DataSource 关闭前落完最后一批日志。
   * Nest 的关闭顺序是 beforeApplicationShutdown → onModuleDestroy → onApplicationShutdown,
   * 而 @nestjs/typeorm 在 onApplicationShutdown 才销毁连接,因此这里必须 await。
   */
  async beforeApplicationShutdown(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.flush();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    // 等待最后一批日志落库:停机时不能丢审计/错误上下文
    await this.flush();
  }

  log(message: unknown, context?: string) {
    this.capture('log', message, context);
    super.log(message, context);
  }

  warn(message: unknown, context?: string) {
    this.capture('warn', message, context);
    super.warn(message, context);
  }

  debug(message: unknown, context?: string) {
    this.capture('debug', message, context);
    super.debug(message, context);
  }

  verbose(message: unknown, context?: string) {
    this.capture('verbose', message, context);
    super.verbose(message, context);
  }

  error(message: unknown, trace?: string, context?: string) {
    this.capture('error', trace ? `${message}\n${trace}` : message, context);
    super.error(message, trace, context);
  }

  private capture(level: string, message: unknown, context?: string) {
    // DB 长时间不可用时丢弃最旧日志,避免内存无限增长
    if (this.buffer.length >= DbLoggerService.MAX_BUFFER) {
      this.buffer.shift();
      this.dropped += 1;
      if (this.dropped === 1 || this.dropped % 1000 === 0) {
        process.stderr.write(
          `[DbLogger] 日志缓冲已达上限 ${DbLoggerService.MAX_BUFFER},已丢弃 ${this.dropped} 条最旧日志\n`,
        );
      }
    }
    this.buffer.push({
      level,
      context: context ?? 'App',
      message: typeof message === 'string' ? message : JSON.stringify(message),
    });
    if (this.buffer.length >= DbLoggerService.MAX_BATCH) void this.flush();
  }

  private flush(): Promise<void> {
    if (this.buffer.length === 0) return this.flushChain;
    const batch = this.buffer.splice(0, this.buffer.length);
    const write = async () => {
      try {
        await this.dataSource
          .createQueryBuilder()
          .insert()
          .into(LogNestjsEntity)
          .values(batch.map((b) => ({ ...b, meta: null })))
          .execute();
      } catch (err) {
        // 直接写 stderr:再走 logger 会递归回到本服务
        process.stderr.write(
          `[DbLogger] 运行日志落库失败(${(err as Error)?.message ?? err}),丢弃 ${batch.length} 条\n`,
        );
      }
    };
    // 串行落库,保证关闭时 await 到的是最后一批而不是并发乱序
    this.flushChain = this.flushChain.then(write, write);
    return this.flushChain;
  }
}
