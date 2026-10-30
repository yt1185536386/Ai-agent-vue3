import http from '../http'

/** 路由决策快照(ai-service /v1/route/resolve 返回) */
export interface RouteDecision {
  mode: 'auto' | 'normal' | 'agent'
  chain: 'normal' | 'agent'
  layer: 'forced' | 'global' | 'L0' | 'L1'
  reason: string
}

/** 智能路由调试(经 NestJS 代理到 ai-service,/nestjs 前缀透传原始响应) */
export const routeApi = {
  /** L0/L1 路由决策:只做判断不执行链路;L1 会真实调用一次分类模型 */
  resolve: (payload: { message: string; model?: string; route_mode?: string }) =>
    http.post<RouteDecision>('/nestjs/v1/route/resolve', payload),
  /** 按指定链路执行一次聊天(adhoc 不落库),用于双轨对照 */
  chat: (payload: {
    messages: { role: string; content: string }[]
    route_mode: 'normal' | 'agent'
    stream: false
  }) => http.post('/nestjs/v1/chat/completions', payload),
}
