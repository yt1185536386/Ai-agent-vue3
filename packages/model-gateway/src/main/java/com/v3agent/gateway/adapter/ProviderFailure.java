package com.v3agent.gateway.adapter;

import com.v3agent.gateway.common.BizException;
import com.v3agent.gateway.client.UpstreamException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClientResponseException;

import java.io.IOException;

/** 路由层消费的统一故障语义:HTTP 状态、是否可切换实例、脱敏前原始信息。 */
public record ProviderFailure(int httpStatus, boolean retryable, String message) {

    /** OpenAI 兼容及通用 HTTP 上游的默认错误分类;厂商适配器可按需覆盖。 */
    public static ProviderFailure from(Throwable error) {
        Throwable current = error;
        for (int depth = 0; current != null && depth < 8; depth++) {
            if (current instanceof BizException e) {
                return new ProviderFailure(e.getHttpStatus(), retryableStatus(e.getHttpStatus()), messageOf(e));
            }
            if (current instanceof UpstreamException e) {
                return new ProviderFailure(e.getStatusCode(), retryableStatus(e.getStatusCode()), messageOf(e));
            }
            if (current instanceof RestClientResponseException e) {
                int status = e.getStatusCode().value();
                return new ProviderFailure(status, retryableStatus(status), messageOf(e));
            }
            if (current instanceof ResourceAccessException || current instanceof IOException) {
                return new ProviderFailure(502, true, messageOf(current));
            }
            if (current.getCause() == current) {
                break;
            }
            current = current.getCause();
        }
        return new ProviderFailure(502, false, messageOf(error));
    }

    private static boolean retryableStatus(int status) {
        return status == 408 || status == 429 || status == 500
                || status == 502 || status == 503 || status == 504;
    }

    private static String messageOf(Throwable error) {
        if (error == null) {
            return "没有可用模型渠道";
        }
        return error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
    }
}
