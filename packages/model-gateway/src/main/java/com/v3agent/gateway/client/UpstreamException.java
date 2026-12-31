package com.v3agent.gateway.client;

/** 实例层保留真实上游状态,供适配层统一分类和路由层判断 Fallback。 */
public class UpstreamException extends RuntimeException {

    private final int statusCode;

    public UpstreamException(int statusCode, String responseBody) {
        super("HTTP " + statusCode + ": " + abbreviate(responseBody));
        this.statusCode = statusCode;
    }

    public int getStatusCode() {
        return statusCode;
    }

    private static String abbreviate(String body) {
        if (body == null || body.isBlank()) {
            return "上游无错误详情";
        }
        return body.substring(0, Math.min(2000, body.length()));
    }
}
