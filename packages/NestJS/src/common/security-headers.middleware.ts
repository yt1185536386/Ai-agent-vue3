import type { NextFunction, Request, Response } from 'express';

/**
 * 安全响应头(SEC-05)。
 *
 * 基础子集始终生效(helmet 核心项,零依赖):
 * - X-Content-Type-Options: nosniff
 * - X-Frame-Options: DENY
 * - Referrer-Policy: no-referrer
 * - X-XSS-Protection: 0(现代浏览器已废弃该头,显式关闭避免旧版误报)
 * - CSP: default-src 'none'; frame-ancestors 'none'(API 不渲染 HTML,取最严值)
 *
 * 增强项通过环境变量开启(默认关闭,避免本地 HTTP 调试时 HSTS 把浏览器锁死):
 * - SECURITY_HSTS=true              → Strict-Transport-Security(含 includeSubDomains)
 * - SECURITY_CROSS_ORIGIN=true       → Cross-Origin-Opener-Policy / -Resource-Policy / -Embedder-Policy
 * - SECURITY_PERMISSIONS_POLICY=true → Permissions-Policy(关闭摄像头/麦克风/定位等)
 * - SECURITY_CSP_ORIGINS=<逗号分隔>  → CSP 的 connect-src 允许来源(前端跨域调用时需要)
 */
export interface SecurityHeaderOptions {
  hsts: boolean;
  hstsMaxAge: number;
  crossOrigin: boolean;
  permissionsPolicy: boolean;
  cspConnectOrigins: string[];
}

export function parseSecurityHeaderOptions(
  env: Record<string, string | undefined>,
): SecurityHeaderOptions {
  const truthy = (v?: string) =>
    ['1', 'true', 'yes', 'on'].includes((v ?? '').trim().toLowerCase());
  return {
    hsts: truthy(env.SECURITY_HSTS),
    hstsMaxAge: Number(env.SECURITY_HSTS_MAX_AGE) || 15_552_000,
    crossOrigin: truthy(env.SECURITY_CROSS_ORIGIN),
    permissionsPolicy: truthy(env.SECURITY_PERMISSIONS_POLICY),
    cspConnectOrigins: (env.SECURITY_CSP_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

/** 组装 CSP 头(API 最严基线 + 可选的 connect-src 来源) */
function buildCsp(options: SecurityHeaderOptions): string {
  const parts = ["default-src 'none'", "frame-ancestors 'none'"];
  if (options.cspConnectOrigins.length) {
    parts.push(`connect-src 'self' ${options.cspConnectOrigins.join(' ')}`.trim());
  }
  return parts.join('; ');
}

export function securityHeaders(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  applySecurityHeaders(res, parseSecurityHeaderOptions(process.env));
  next();
}

/** 供测试与自定义装配复用 */
export function applySecurityHeaders(
  res: Response,
  options: SecurityHeaderOptions,
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Content-Security-Policy', buildCsp(options));

  if (options.hsts) {
    res.setHeader(
      'Strict-Transport-Security',
      `max-age=${options.hstsMaxAge}; includeSubDomains`,
    );
  }
  if (options.crossOrigin) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  }
  if (options.permissionsPolicy) {
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    );
  }
}
