/**
 * 统一错误码表(API-01)。
 *
 * 约定:
 * - 错误码为「字符串常量」,便于前端按码分支处理(而非依赖文案或 HTTP 状态);
 * - 命名空间: AUTH_* 身份认证 / PERM_* 授权 / QUOTA_* 配额限流 /
 *   UPSTREAM_* 上游依赖 / VALIDATION_* 入参校验 / SYS_* 系统;
 * - 每个码对应一个 HTTP 状态码,HttpExceptionFilter 依此渲染响应体。
 *
 * 兼容性:OpenAI 兼容链路(/v1/**)与 Java 侧 errCode 风格仍原样透传,
 * 本表只用于本服务自有接口与统一兜底渲染。
 */
export const ErrorCode = {
  // ---------- AUTH_*:身份认证 ----------
  /** 未登录 / token 缺失 */
  AUTH_UNAUTHORIZED: 'AUTH_UNAUTHORIZED',
  /** token 无效(签名错误、结构错误) */
  AUTH_TOKEN_INVALID: 'AUTH_TOKEN_INVALID',
  /** token 已过期 */
  AUTH_TOKEN_EXPIRED: 'AUTH_TOKEN_EXPIRED',
  /** token 已被吊销(登出或强制下线) */
  AUTH_TOKEN_REVOKED: 'AUTH_TOKEN_REVOKED',
  /** refresh token 无效或已过期 */
  AUTH_REFRESH_INVALID: 'AUTH_REFRESH_INVALID',
  /** 检测到 refresh token 重放,整个 token family 已被吊销 */
  AUTH_REFRESH_REUSED: 'AUTH_REFRESH_REUSED',
  /** 账号被强制下线 / 密码已修改,必须重新登录 */
  AUTH_FORCE_RELOGIN: 'AUTH_FORCE_RELOGIN',
  /** 用户名或密码错误 */
  AUTH_CREDENTIALS_INVALID: 'AUTH_CREDENTIALS_INVALID',
  /** 账号已被禁用 */
  AUTH_ACCOUNT_DISABLED: 'AUTH_ACCOUNT_DISABLED',
  /** 登录失败次数过多被锁定 */
  AUTH_ACCOUNT_LOCKED: 'AUTH_ACCOUNT_LOCKED',
  /** 注册入口已关闭(生产默认禁止公开注册) */
  AUTH_REGISTER_DISABLED: 'AUTH_REGISTER_DISABLED',
  /** 内部服务签名校验失败 */
  AUTH_INTERNAL_SIGNATURE_INVALID: 'AUTH_INTERNAL_SIGNATURE_INVALID',
  /** 内部服务密钥不匹配 */
  AUTH_INTERNAL_SERVICE_INVALID: 'AUTH_INTERNAL_SERVICE_INVALID',

  // ---------- PERM_*:授权 ----------
  /** 没有操作权限 */
  PERM_DENIED: 'PERM_DENIED',
  /** 仅超级管理员可执行 */
  PERM_SUPER_REQUIRED: 'PERM_SUPER_REQUIRED',

  // ---------- QUOTA_*:配额与限流 ----------
  /** 触发全局限流 */
  QUOTA_RATE_LIMITED: 'QUOTA_RATE_LIMITED',
  /** 注册接口限流 */
  QUOTA_REGISTER_RATE_LIMITED: 'QUOTA_REGISTER_RATE_LIMITED',
  /** 单用户日配额耗尽 */
  QUOTA_DAILY_EXCEEDED: 'QUOTA_DAILY_EXCEEDED',
  /** 上传文件数超限 */
  QUOTA_UPLOAD_FILES_EXCEEDED: 'QUOTA_UPLOAD_FILES_EXCEEDED',
  /** 上传日流量超限 */
  QUOTA_UPLOAD_BYTES_EXCEEDED: 'QUOTA_UPLOAD_BYTES_EXCEEDED',

  // ---------- UPSTREAM_*:上游依赖 ----------
  /** 上游超时 */
  UPSTREAM_TIMEOUT: 'UPSTREAM_TIMEOUT',
  /** 上游熔断打开,快速失败 */
  UPSTREAM_CIRCUIT_OPEN: 'UPSTREAM_CIRCUIT_OPEN',
  /** 上游连接失败 / 5xx */
  UPSTREAM_UNAVAILABLE: 'UPSTREAM_UNAVAILABLE',
  /** 上游返回非法响应 */
  UPSTREAM_BAD_GATEWAY: 'UPSTREAM_BAD_GATEWAY',
  /** 并发舱壁已满 */
  UPSTREAM_OVERLOADED: 'UPSTREAM_OVERLOADED',

  // ---------- VALIDATION_*:入参 ----------
  /** DTO 校验失败(含未知字段) */
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  /** 通用非法请求 */
  BAD_REQUEST: 'BAD_REQUEST',
  /** 资源不存在 */
  NOT_FOUND: 'NOT_FOUND',
  /** 资源冲突 */
  CONFLICT: 'CONFLICT',

  // ---------- SYS_*:系统 ----------
  /** 未分类的服务端异常 */
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

/** 错误码 → HTTP 状态码映射 */
export const ERROR_CODE_STATUS: Record<ErrorCodeValue, number> = {
  AUTH_UNAUTHORIZED: 401,
  AUTH_TOKEN_INVALID: 401,
  AUTH_TOKEN_EXPIRED: 401,
  AUTH_TOKEN_REVOKED: 401,
  AUTH_REFRESH_INVALID: 401,
  AUTH_REFRESH_REUSED: 401,
  AUTH_FORCE_RELOGIN: 401,
  AUTH_CREDENTIALS_INVALID: 401,
  AUTH_ACCOUNT_DISABLED: 403,
  AUTH_ACCOUNT_LOCKED: 429,
  AUTH_REGISTER_DISABLED: 403,
  AUTH_INTERNAL_SIGNATURE_INVALID: 401,
  AUTH_INTERNAL_SERVICE_INVALID: 401,
  PERM_DENIED: 403,
  PERM_SUPER_REQUIRED: 403,
  QUOTA_RATE_LIMITED: 429,
  QUOTA_REGISTER_RATE_LIMITED: 429,
  QUOTA_DAILY_EXCEEDED: 429,
  QUOTA_UPLOAD_FILES_EXCEEDED: 429,
  QUOTA_UPLOAD_BYTES_EXCEEDED: 429,
  UPSTREAM_TIMEOUT: 504,
  UPSTREAM_CIRCUIT_OPEN: 503,
  UPSTREAM_UNAVAILABLE: 502,
  UPSTREAM_BAD_GATEWAY: 502,
  UPSTREAM_OVERLOADED: 503,
  VALIDATION_FAILED: 400,
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INTERNAL_ERROR: 500,
};

/** 反查:HTTP 状态码 → 兜底错误码 */
export function defaultErrorCodeForStatus(status: number): ErrorCodeValue {
  switch (status) {
    case 400:
      return ErrorCode.BAD_REQUEST;
    case 401:
      return ErrorCode.AUTH_UNAUTHORIZED;
    case 403:
      return ErrorCode.PERM_DENIED;
    case 404:
      return ErrorCode.NOT_FOUND;
    case 409:
      return ErrorCode.CONFLICT;
    case 429:
      return ErrorCode.QUOTA_RATE_LIMITED;
    case 502:
      return ErrorCode.UPSTREAM_BAD_GATEWAY;
    case 503:
      return ErrorCode.UPSTREAM_UNAVAILABLE;
    case 504:
      return ErrorCode.UPSTREAM_TIMEOUT;
    default:
      return status >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.BAD_REQUEST;
  }
}

/** 统一错误响应体 */
export interface UnifiedErrorBody {
  code: ErrorCodeValue | number;
  message: string;
  data: null;
}
