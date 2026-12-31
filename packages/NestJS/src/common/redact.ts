/**
 * 日志脱敏(OBS-02)。
 *
 * 目标:任何落到 log_nestjs / 控制台 / 审计明细的内容里,
 * 都不应出现明文的 token、密码、API Key、服务密钥。
 * 做法:
 * - 结构化对象:按键名匹配敏感词,值替换为固定掩码;
 * - 自由文本:抹掉 "Bearer xxx"、"password=xxx"、"key: xxx" 一类片段;
 * - 同时限制单条日志长度,超长截断并标注。
 */

/** 敏感键名(不区分大小写,匹配即掩码) */
const SENSITIVE_KEY_PATTERN =
  /^(authorization|proxy-authorization|cookie|set-cookie|password|passwd|pwd|old_?password|new_?password|confirm|token|access_?token|refresh_?token|id_?token|jwt|secret|api_?key|apikey|x-api-key|x-service-key|service_?key|private_?key|client_?secret|session_?id|signature|x-signature)$/i;

/** 掩码占位 */
export const REDACTED = '***';

/** 单条日志最大长度(超长截断) */
export const MAX_LOG_LENGTH = 4000;

/** 判断键名是否敏感 */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key.trim());
}

/**
 * 深度脱敏任意对象(循环引用安全)。
 * 保留原始类型结构,敏感值替换为 REDACTED。
 */
export function redactObject<T>(input: T, seen = new WeakSet<object>()): T {
  if (input === null || input === undefined) {
    return input;
  }
  if (typeof input === 'string') {
    return redactText(input) as unknown as T;
  }
  if (typeof input !== 'object') {
    return input;
  }
  if (seen.has(input as object)) {
    return '[Circular]' as unknown as T;
  }
  seen.add(input as object);
  if (Array.isArray(input)) {
    return input.map((item) => redactObject(item, seen)) as unknown as T;
  }
  if (input instanceof Date) {
    return input;
  }
  if (input instanceof Error) {
    return {
      name: input.name,
      message: redactText(input.message),
      stack: input.stack ? redactText(input.stack) : undefined,
    } as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    out[key] = isSensitiveKey(key) ? REDACTED : redactObject(value, seen);
  }
  return out as unknown as T;
}

/** 文本中的敏感片段(逐条抹除) */
const TEXT_RULES: Array<[RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [
    /\b(authorization|password|passwd|pwd|token|api[_-]?key|secret|service[_-]?key|x-service-key)\b\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;&}]+)/gi,
    `$1=${REDACTED}`,
  ],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, REDACTED],
];

/** 文本脱敏 */
export function redactText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of TEXT_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** 截断超长文本并标注 */
export function truncateLog(text: string, max = MAX_LOG_LENGTH): string {
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, max)}...(已截断,原始长度 ${text.length})`;
}

/** 日志落库前的统一处理:脱敏 + 截断 */
export function sanitizeLogText(text: string, max = MAX_LOG_LENGTH): string {
  return truncateLog(redactText(text), max);
}
