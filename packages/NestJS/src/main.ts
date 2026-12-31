import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import * as path from 'path';
import { config as dotenvConfig } from 'dotenv';
import { AppModule } from './app.module';
import { DbLoggerService } from './logging/db-logger.service';
import { requestIdMiddleware } from './common/request-id.middleware';
import { securityHeaders } from './common/security-headers.middleware';
import { RateLimitService } from './common/rate-limit.middleware';

// 无论从哪个 cwd 启动,都读取 NestJS 目录下的 .env
dotenvConfig({ path: path.resolve(__dirname, '../.env') });

/**
 * 启动密钥校验:JWT_SECRET 与 NESTJS_SERVICE_KEY 是身份伪造的两把总钥匙
 * (JWT 签发 + 服务间自报用户身份)。缺失/已知占位符时生产拒绝启动,
 * 开发环境打印警告;过短仅警告。
 */
function assertSecrets() {
  const placeholders = new Set([
    '',
    'your-jwt-secret-key-change-in-production',
    'internal-service-key-between-nestjs-and-ai-service',
    'generate-a-random-secret-here',
  ]);
  const isProd = process.env.NODE_ENV === 'production';
  const check = (name: string) => {
    const value = process.env[name] ?? '';
    if (placeholders.has(value)) {
      const msg = `${name} 未配置或仍是示例占位符,请生成 ≥32 字符随机密钥(如 openssl rand -hex 32)`;
      if (isProd) {
        throw new Error(msg);
      }
      console.warn(`[安全警告] ${msg}(开发环境放行,生产将拒绝启动)`);
    } else if (value.length < 32) {
      console.warn(`[安全警告] ${name} 长度不足 32 字符,建议更换为高强度随机值`);
    }
  };
  check('JWT_SECRET');
  check('NESTJS_SERVICE_KEY');
}

async function bootstrap() {
  assertSecrets();
  // 关闭默认 bodyParser(默认 JSON 上限 100KB,装不下 base64 图片)
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  // JSON 上限需容纳 20MB 图片转 base64 后的膨胀;表单接口单独收紧
  app.useBodyParser('json', {
    limit: process.env.REQUEST_BODY_LIMIT || '50mb',
  });
  app.useBodyParser('urlencoded', {
    limit: process.env.REQUEST_FORM_LIMIT || '1mb',
    extended: true,
  });

  // 运行日志落库:全局 logger 换成 DbLoggerService(控制台照常输出,另批量写 log_nestjs 表)
  app.useLogger(app.get(DbLoggerService));

  // 全链路请求 ID:后续转发链路(NestJS → ai-service → model-gateway)按它关联日志
  app.use(requestIdMiddleware);

  // 安全响应头(helmet 核心子集)+ 全局限流(防刷;模型路径另有网关 QPM/TPM)
  app.use(securityHeaders);
  // 限流由 Nest provider 管理,便于在 Redis 与进程内存之间切换并在停机时释放连接
  app.use(app.get(RateLimitService).middleware);

  // CORS 白名单:CORS_ORIGINS 逗号分隔;未配置时默认只放行本地开发端口,
  // 生产环境务必显式配置(原先 origin:true 等于全站放开带凭证跨域)
  const corsOrigins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({
    origin:
      corsOrigins.length > 0
        ? corsOrigins
        : ['http://localhost:26012', 'http://localhost:26013'],
    credentials: true,
  });

  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  // 优雅停机:收到 SIGTERM 后停止接新请求,存量请求处理完再退出
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 26011);
}
bootstrap();
