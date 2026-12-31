import { BadRequestException, ValidationError } from '@nestjs/common';
import { ErrorCode } from './error-codes';
import { ApiException } from './api-exception';

/**
 * ValidationPipe 异常工厂(API-01)。
 *
 * 默认的 NestJS 校验错误体是 `{ statusCode, message: string[], error }`,
 * 前端读到的是数组而不是文案。这里统一转成:
 * `{ code: 'VALIDATION_FAILED', message: '字段 a 不能为空; 字段 b 必须是字符串', data: null }`
 *
 * 字段顺序按 DTO 声明顺序输出,便于前端与日志对照。
 */
export function flattenValidationErrors(
  errors: ValidationError[],
  parentPath = '',
): string[] {
  const out: string[] = [];
  for (const error of errors ?? []) {
    const field = parentPath
      ? `${parentPath}.${error.property}`
      : error.property;
    const messages = error.constraints ? Object.values(error.constraints) : [];
    if (messages.length) {
      for (const message of messages) {
        out.push(`${field}: ${message}`);
      }
    }
    if (error.children?.length) {
      out.push(...flattenValidationErrors(error.children, field));
    }
  }
  return out;
}

/** 校验失败 → 统一错误体 */
export function validationExceptionFactory(
  errors: ValidationError[],
): ApiException {
  const messages = flattenValidationErrors(errors);
  const detail = messages.length ? messages.join('; ') : '请求参数校验失败';
  return new ApiException(ErrorCode.VALIDATION_FAILED, detail, 400);
}

/** 供不需要 ApiException 的场景回退到 BadRequestException */
export function toBadRequest(errors: ValidationError[]): BadRequestException {
  const messages = flattenValidationErrors(errors);
  return new BadRequestException(messages.join('; ') || '请求参数校验失败');
}

