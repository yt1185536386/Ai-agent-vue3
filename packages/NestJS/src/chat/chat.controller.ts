import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Logger,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { pipeSseWithFallback, writeSseError } from '../common/sse-forward.util';
import { ChatService } from './chat.service';

/**
 * OpenAI 兼容代理:前端把 baseURL 指向本服务即可,
 * 支持普通 JSON 响应与 stream: true 的 SSE 流式响应。
 */
@Controller('v1')
@UseGuards(JwtAuthGuard)
export class ChatController {
  private readonly logger = new Logger(ChatController.name);

  constructor(private readonly chatService: ChatService) {}

  /** 从 JWT 载荷中取用户 id(所有用户态接口共用) */
  private uid(req: Request): string {
    return (req.user as { userId: string }).userId;
  }

  /** 查询所有模型来源及当前用户的来源 */
  @Get('providers')
  providers(@Req() req: Request) {
    return this.chatService.listProviders(this.uid(req));
  }

  /** 切换模型来源(切换后使用来源默认模型,前端需重新查询模型列表) */
  @Put('providers/current')
  async setCurrentProvider(
    @Body() body: { provider?: string },
    @Req() req: Request,
  ): Promise<{ current: string; model: string }> {
    const key = body?.provider?.trim();
    if (!key) {
      throw new BadRequestException('provider 不能为空');
    }
    const userId = this.uid(req);
    await this.chatService.setActiveProvider(userId, key);
    return {
      current: key,
      model: await this.chatService.getUserModel(userId),
    };
  }

  /** 查询当前用户来源可用的模型列表,并返回当前生效的模型及其能力 */
  @Get('models')
  async models(@Req() req: Request): Promise<{
    data: unknown;
    current: string;
    capabilities: { image: boolean; doc: boolean; thinking: boolean };
  }> {
    const userId = this.uid(req);
    const data = (await this.chatService.listModels(userId)) as {
      data?: Array<Record<string, unknown>>;
    };
    // 为每个模型附加能力标记,便于前端直接展示
    if (Array.isArray(data?.data)) {
      data.data = data.data.map((m) => ({
        ...m,
        capabilities: this.chatService.getCapabilities(
          String((m as { id?: string }).id ?? ''),
        ),
      }));
    }
    const current = await this.chatService.getUserModel(userId);
    return {
      data,
      current,
      capabilities: this.chatService.getCapabilities(current),
    };
  }

  /** 切换当前用户生效的模型 */
  @Put('models/current')
  async setCurrentModel(
    @Body() body: { model?: string },
    @Req() req: Request,
  ): Promise<{
    current: string;
    capabilities: { image: boolean; doc: boolean };
  }> {
    const model = body?.model?.trim();
    if (!model) {
      throw new BadRequestException('model 不能为空');
    }
    const userId = this.uid(req);
    await this.chatService.setActiveModel(userId, model);
    return {
      current: model,
      capabilities: this.chatService.getCapabilities(model),
    };
  }

  /** 从 HttpException/OpenAI 错误结构中提取可读信息 */
  private errorMessage(error: unknown): string {
    const anyErr = error as {
      response?: { error?: { message?: string } };
      message?: string;
    };
    return anyErr?.response?.error?.message ?? anyErr?.message ?? '上游服务调用失败';
  }

  @Post('chat/completions')
  async completions(
    @Body() body: Record<string, any>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const user = req.user as { userId: string; username: string };
    let upstream: globalThis.Response;
    try {
      upstream = await this.chatService.chatCompletions(
        body,
        user.userId,
        user.username,
        // 全链路请求 ID:透传给 ai-service(由其转发至 model-gateway 落计量日志)
        (req as Request & { requestId?: string }).requestId,
        req,
      );
    } catch (error) {
      // 响应头返回前的失败(连接拒绝/上游 4xx 5xx):
      // 流式请求必须以 SSE 错误帧回应 —— 前端 fetchSSE 无法处理非 SSE 的 5xx,
      // 历史上会导致前端崩溃或无响应;非流式请求维持原异常语义(JSON 错误体)
      const message = this.errorMessage(error);
      this.logger.error(`chat completions 上游调用失败: ${message}`);
      if (body.stream) {
        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();
        writeSseError(res, message);
        res.end();
        return;
      }
      throw error;
    }

    res.status(upstream.status);
    res.setHeader(
      'Content-Type',
      upstream.headers.get('content-type') ?? 'application/json',
    );

    if (body.stream && upstream.body) {
      // SSE 流式转发(含断流兜底:向上游/客户端双侧挂错误处理)
      pipeSseWithFallback(upstream, res, this.logger);
      return;
    }

    // 非流式:JSON 原样透传(AI 服务层已含 content_format/reasoning_content 等加工结果)
    res.send(await upstream.text());
  }

  /** 路由调试(管理端用):对一段文本做 L0/L1 路由决策,不执行聊天链路 */
  @Post('route/resolve')
  routeResolve(
    @Body()
    body: {
      message?: string;
      provider?: string;
      model?: string;
      route_mode?: string;
    },
    @Req() req: Request,
  ) {
    const user = req.user as { userId: string };
    return this.chatService.routeResolve(
      body,
      user.userId,
      (req as Request & { requestId?: string }).requestId,
    );
  }
}
