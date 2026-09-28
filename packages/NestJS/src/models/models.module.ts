import { Module } from '@nestjs/common';
import { ModelsService } from './models.service';

/**
 * 模型来源模块:经网关 internal 接口(GET /v1/channels)读取启用渠道,
 * 不再直读网关侧 channels 表(读收口,channel.entity 只读映射已删除)。
 * 管理端增删改统一走 ServerManegeUI -> Java model-gateway /api/channels,
 * 原 /v1/admin/models 接口与 model_providers 表已废弃。
 */
@Module({
  providers: [ModelsService],
  exports: [ModelsService],
})
export class ModelsModule {}
