import { Module } from '@nestjs/common';
import { AdminGatewayProxyController } from './admin-gateway-proxy.controller';
import { AiServiceProxyController } from './ai-service-proxy.controller';

/**
 * 管理端统一入口代理:管理端前端(26013)对 model-gateway(/api/**)与
 * ai-service(/v1/pe|cx/**)的请求全部改经 NestJS 中转,
 * 生产环境只需暴露 NestJS 一个端口,鉴权语义统一由本服务收口。
 * JWT/权限校验走 app.module 注册的全局守卫,无需在此重复注册。
 */
@Module({
  controllers: [AdminGatewayProxyController, AiServiceProxyController],
})
export class AdminProxyModule {}
