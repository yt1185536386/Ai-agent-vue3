package com.v3agent.gateway.adapter;

import java.util.Arrays;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** OpenAI 兼容 SSE:字节原样透传,同时保留流尾用于 usage 提取与缺失时粗估。 */
public class OpenAiStreamNormalizer implements StreamNormalizer {

    private static final Pattern USAGE_PROMPT = Pattern.compile("\"prompt_tokens\"\\s*:\\s*(\\d+)");
    private static final Pattern USAGE_COMPLETION = Pattern.compile("\"completion_tokens\"\\s*:\\s*(\\d+)");
    private static final int TAIL_CAP = 64 * 1024;

    private final StringBuilder tail = new StringBuilder();

    @Override
    public byte[] onChunk(byte[] chunk, int length) {
        appendCapped(new String(chunk, 0, length, java.nio.charset.StandardCharsets.UTF_8));
        return Arrays.copyOf(chunk, length);
    }

    @Override
    public TokenUsage usage() {
        int usageIdx = tail.lastIndexOf("\"usage\"");
        if (usageIdx < 0) {
            return TokenUsage.EMPTY;
        }
        String slice = tail.substring(usageIdx);
        Matcher pm = USAGE_PROMPT.matcher(slice);
        Matcher cm = USAGE_COMPLETION.matcher(slice);
        return new TokenUsage(
                pm.find() ? Integer.parseInt(pm.group(1)) : 0,
                cm.find() ? Integer.parseInt(cm.group(1)) : 0);
    }

    @Override
    public String completionText() {
        return tail.toString().replace("data:", "").replace("\"delta\"", "");
    }

    private void appendCapped(String chunk) {
        tail.append(chunk);
        if (tail.length() > TAIL_CAP) {
            tail.delete(0, tail.length() - TAIL_CAP);
        }
    }
}
