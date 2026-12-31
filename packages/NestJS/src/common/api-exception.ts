import { HttpException, HttpStatus } from '@nestjs/common';
import { ERROR_CODE_STATUS, ErrorCode, ErrorCodeValue } from './error-codes';

/**
 * 统一业务异常(API-01)。
 *
 * 约定:抛出的异常体固定为 `{ code, message, data }`,
 * 其中 `code` 是字符串错误码(AUTH_ 前缀 / PERM_ 前缀 / QUOTA_ 前缀 / UPSTREAM_ 前缀等),
 * 由 HttpExceptionFilter 原样下发,前端可按码分支处理。
 *
 * 兼容性:OpenAI 兼容链路(/v1/**)与 Java 侧 errCode 风格仍走
 * "body 含 error 对象 / errCode 字段即原样透传"的分支,不受本类影响。
 */
export class ApiException extends HttpException {
  constructor(
    readonly code: ErrorCodeValue,
    message: string,
    status?: number,
  ) {
    super(
      { code, message, data: null },
      status ?? ERROR_CODE_STATUS[code] ?? HttpStatus.INTERNAL_SERVER_ERROR,
    );
  }
}

/** 401:未登录 / token 失效 */
export function unauthorized(
  message: string,
  code: ErrorCodeValue = ErrorCode.AUTH_UNAUTHORIZED,
): ApiException {
  return new ApiException(code, message, 401);
}

/** 403:权限不足 */
export function forbidden(
  message: string,
  code: ErrorCodeValue = ErrorCode.PERM_DENIED,
): ApiException {
  return new ApiException(code, message, 403);
}

/** 400:入参非法 */
export function badRequest(
  message: string,
  code: ErrorCodeValue = ErrorCode.BAD_REQUEST,
): ApiException {
  return new ApiException(code, message, 400);
}

/** 429:配额 / 限流 */
export function tooManyRequests(
  message: string,
  code: ErrorCodeValue = ErrorCode.QUOTA_RATE_LIMITED,
): ApiException {
  return new ApiException(code, message, 429);
}

