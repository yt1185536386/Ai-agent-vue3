import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * 请求级上下文(OBS-01 / OBS-02)。
 *
 * 用 AsyncLocalStorage 承载 requestId / traceId / userId,
 * 让日志组件(DbLoggerService)与指标组件无需层层透传参数即可拿到上下文。
 */
export interface RequestContext {
  requestId?: string;
  traceId?: string;
  spanId?: string;
  userId?: string;
  route?: string;
  method?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** 在给定上下文中执行回调(上下文对其内部所有异步调用可见) */
export function runWithRequestContext<T>(
  context: RequestContext,
  fn: () => T,
): T {
  return storage.run(context, fn);
}

/** 读取当前请求上下文(不在请求链路上时返回 undefined) */
export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/** 就地修改当前请求上下文(需已处于 runWithRequestContext 内) */
export function updateRequestContext(patch: RequestContext): void {
  const store = storage.getStore();
  if (store) {
    Object.assign(store, patch);
  }
}
