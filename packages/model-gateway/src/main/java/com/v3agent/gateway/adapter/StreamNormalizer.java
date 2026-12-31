package com.v3agent.gateway.adapter;

import java.io.IOException;

/**
 * 单次上游流的协议归一化器。实现类可在内部按 SSE 事件边界缓冲,
 * 因此新增厂商协议时不依赖实例层的原始字节分块方式。
 */
public interface StreamNormalizer {

    /** 消费一段原始字节,返回本次可下发给客户端的标准 SSE 字节。 */
    byte[] onChunk(byte[] chunk, int length) throws IOException;

    /** 上游 EOF 后刷新适配器内部缓冲。 */
    default byte[] onComplete() throws IOException {
        return new byte[0];
    }

    default TokenUsage usage() {
        return TokenUsage.EMPTY;
    }

    /** usage 缺失时供计量组件粗估输出 token。 */
    default String completionText() {
        return "";
    }
}
