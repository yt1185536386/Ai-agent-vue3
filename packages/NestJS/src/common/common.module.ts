import { Global, Module } from '@nestjs/common';
import { RateLimitService } from './rate-limit.middleware';
import { UpstreamClient } from './upstream-client';

/** 全局基础设施:上游客户端与全局限流,供所有业务模块直接注入 */
@Global()
@Module({
  providers: [UpstreamClient, RateLimitService],
  exports: [UpstreamClient, RateLimitService],
})
export class CommonModule {}
