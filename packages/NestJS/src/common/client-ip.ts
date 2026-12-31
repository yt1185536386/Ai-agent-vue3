import type { Request } from 'express';

/**
 * 真实客户端 IP 解析(SEC-01)。
 *
 * 背景:服务部署在 Nginx / SLB / Ingress 之后时,`req.ip` 恒为代理地址,
 * 限流退化为「全站共享一个桶」,登录爆破锁会误伤全部用户。
 *
 * 安全要点:
 * - X-Forwarded-For 的最左侧由客户端可伪造,必须**从右往左**扫描,
 *   跳过受信任代理网段,取第一个不受信任的地址作为真实客户端;
 * - TRUST_PROXY=true(信任全部)时取 XFF 最左侧,等价于「客户端自报 IP」,
 *   仅适合内网/本地开发,生产必须配置具体网段。
 */

export interface TrustProxySettings {
  /** 是否信任上游代理 */
  readonly enabled: boolean;
  /** 信任跳数(>0 时按跳数截断,0 表示按网段判断) */
  readonly hops: number;
  /** 受信任代理的 IP 或 CIDR 网段 */
  readonly ranges: string[];
  /** 是否信任全部代理(TRUST_PROXY=true) */
  readonly trustAll: boolean;
}

export const TRUST_PROXY_DISABLED: TrustProxySettings = {
  enabled: false,
  hops: 0,
  ranges: [],
  trustAll: false,
};

/**
 * 进程级生效的 trust proxy 配置。
 * main.ts 在 bootstrap 早期(创建 app 之前)调用 configureTrustProxy(),
 * 之后所有中间件/服务(getClientIp 默认参数)共用同一份配置,
 * 避免各处各自解析环境变量导致口径不一致。
 */
let activeSettings: TrustProxySettings = TRUST_PROXY_DISABLED;

export function configureTrustProxy(settings: TrustProxySettings): void {
  activeSettings = settings;
}

export function currentTrustProxySettings(): TrustProxySettings {
  return activeSettings;
}

/**
 * 转换为 express `trust proxy` 可接受的值:
 * - 关闭 → false
 * - 信任全部 → true
 * - 固定跳数 → number
 * - 网段白名单 → string[] (express 用 proxy-addr 支持 IP 与 CIDR)
 */
export function toExpressTrustProxy(
  settings: TrustProxySettings,
): boolean | number | string[] {
  if (!settings.enabled) {
    return false;
  }
  if (settings.trustAll) {
    return true;
  }
  if (settings.hops > 0) {
    return settings.hops;
  }
  return settings.ranges;
}

/** 解析 TRUST_PROXY:false/off、true/all、跳数、或逗号分隔的 IP/CIDR 网段 */
export function parseTrustProxy(raw: string | undefined): TrustProxySettings {
  const value = (raw ?? '').trim();
  if (!value) {
    return TRUST_PROXY_DISABLED;
  }
  const lower = value.toLowerCase();
  if (['false', '0', 'off', 'no', 'none'].includes(lower)) {
    return TRUST_PROXY_DISABLED;
  }
  if (['true', 'all', 'on', 'yes'].includes(lower)) {
    return { enabled: true, hops: 0, ranges: [], trustAll: true };
  }
  if (/^\d+$/.test(value)) {
    return {
      enabled: true,
      hops: Number(value),
      ranges: [],
      trustAll: false,
    };
  }
  const ranges = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    enabled: ranges.length > 0,
    hops: 0,
    ranges,
    trustAll: false,
  };
}

/**
 * 取真实客户端 IP。
 * @param req express 请求
 * @param settings TRUST_PROXY 解析结果
 */
export function getClientIp(
  req: Request,
  settings: TrustProxySettings = activeSettings,
): string {
  const socketAddr = normalizeIp(req.socket?.remoteAddress ?? '');
  if (!settings.enabled) {
    return socketAddr || 'unknown';
  }
  const header = req.headers['x-forwarded-for'];
  const raw = Array.isArray(header) ? header.join(',') : (header ?? '');
  const chain = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(normalizeIp)
    .filter(Boolean);
  if (!chain.length) {
    return socketAddr || 'unknown';
  }
  if (settings.trustAll) {
    // 信任全部代理:最左侧即客户端(客户端可伪造,仅建议内网使用)
    return chain[0];
  }
  // ordered[0] = socket(最近一跳代理),其后为 XFF 由右往左的地址链
  const ordered = [socketAddr, ...chain.slice().reverse()].filter(Boolean);
  if (settings.hops > 0) {
    // 固定跳数语义:信任前 N 跳,取第 N 跳看到的地址
    return ordered[Math.min(settings.hops, ordered.length - 1)];
  }
  // 网段语义:从右往左跳过受信任代理,第一个不受信任的即真实客户端
  for (let i = 1; i < ordered.length; i++) {
    if (!isTrustedProxy(ordered[i], settings.ranges)) {
      return ordered[i];
    }
  }
  return chain[0];
}

/** 归一化 IP:去掉 IPv4-mapped 前缀与 zone id */
export function normalizeIp(ip: string): string {
  let value = (ip ?? '').trim().toLowerCase();
  if (!value) {
    return '';
  }
  const zone = value.indexOf('%');
  if (zone >= 0) {
    value = value.slice(0, zone);
  }
  if (value.startsWith('::ffff:')) {
    value = value.slice('::ffff:'.length);
  }
  return value;
}

/** 判断地址是否落在受信任网段内 */
export function isTrustedProxy(ip: string, ranges: string[]): boolean {
  if (!ranges.length) {
    return false;
  }
  const target = toBytes(normalizeIp(ip));
  if (!target) {
    return false;
  }
  return ranges.some((range) => {
    const parsed = parseCidr(range);
    if (!parsed || parsed.bytes.length !== target.length) {
      return false;
    }
    return matchPrefix(target, parsed.bytes, parsed.prefix);
  });
}

interface Cidr {
  bytes: number[];
  prefix: number;
}

function parseCidr(range: string): Cidr | null {
  const [addr, prefixRaw] = range.trim().split('/');
  const bytes = toBytes(normalizeIp(addr));
  if (!bytes) {
    return null;
  }
  const maxBits = bytes.length * 8;
  const prefix = prefixRaw === undefined ? maxBits : Number(prefixRaw);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxBits) {
    return null;
  }
  return { bytes, prefix };
}

function matchPrefix(target: number[], network: number[], prefix: number) {
  let remaining = prefix;
  for (let i = 0; i < target.length; i++) {
    if (remaining <= 0) {
      return true;
    }
    const take = Math.min(8, remaining);
    const mask = take === 8 ? 0xff : (0xff << (8 - take)) & 0xff;
    if ((target[i] & mask) !== (network[i] & mask)) {
      return false;
    }
    remaining -= take;
  }
  return true;
}

/** IP 字符串转字节数组:IPv4 → 4 字节,IPv6 → 16 字节 */
function toBytes(ip: string): number[] | null {
  if (!ip) {
    return null;
  }
  if (ip.includes(':')) {
    return parseIpv6(ip);
  }
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number(part);
    if (n > 255) {
      return null;
    }
    bytes.push(n);
  }
  return bytes;
}

function parseIpv6(ip: string): number[] | null {
  const doubleColon = ip.indexOf('::');
  if (doubleColon >= 0 && ip.indexOf('::', doubleColon + 1) >= 0) {
    return null;
  }
  const headRaw = doubleColon >= 0 ? ip.slice(0, doubleColon) : ip;
  const tailRaw = doubleColon >= 0 ? ip.slice(doubleColon + 2) : '';
  const head = headRaw ? headRaw.split(':') : [];
  const tail = tailRaw ? tailRaw.split(':') : [];
  const groups = [...head, ...tail];
  if (groups.some((g) => g && !/^[0-9a-f]{1,4}$/.test(g))) {
    return null;
  }
  const missing = 8 - groups.length;
  if (doubleColon < 0 && missing !== 0) {
    return null;
  }
  if (missing < 0) {
    return null;
  }
  const all = doubleColon >= 0 ? [...head, ...Array(missing).fill('0'), ...tail] : groups;
  const bytes: number[] = [];
  for (const group of all) {
    const value = parseInt(group || '0', 16);
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  return bytes.length === 16 ? bytes : null;
}
