package com.v3agent.gateway.ratelimit;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 进程内存熔断窗口(原 CircuitBreaker 内嵌逻辑原样迁出)。
 * 语义: CLOSED -> (窗口内 ≥5 次调用且失败率 ≥ 阈值) OPEN -> (冷却结束) HALF_OPEN
 *       -> (试探成功) CLOSED / (试探失败) OPEN。
 */
public class LocalCircuitStore implements CircuitStore {

    private enum State { CLOSED, OPEN, HALF_OPEN }

    private static final class Window {
        private State state = State.CLOSED;
        private long openUntilMillis;
        /** 窗口内 [timestampMillis, success?] */
        private final Deque<long[]> calls = new ArrayDeque<>();

        public synchronized boolean allowRequest(int openSeconds) {
            long now = System.currentTimeMillis();
            if (state == State.OPEN) {
                if (now < openUntilMillis) {
                    return false;
                }
                state = State.HALF_OPEN; // 放行一个试探请求
            }
            return true;
        }

        public synchronized Double record(int windowSeconds, int failureRateThreshold, int openSeconds, boolean success) {
            long now = System.currentTimeMillis();
            boolean openedNow = false;
            if (state == State.HALF_OPEN) {
                state = success ? State.CLOSED : State.OPEN;
                if (state == State.OPEN) {
                    openUntilMillis = now + openSeconds * 1000L;
                    openedNow = true;
                }
            }
            calls.addLast(new long[]{now, success ? 1 : 0});
            long cutoff = now - windowSeconds * 1000L;
            while (!calls.isEmpty() && calls.peekFirst()[0] < cutoff) {
                calls.pollFirst();
            }
            if (calls.isEmpty()) {
                return null;
            }
            long failures = calls.stream().filter(c -> c[1] == 0).count();
            double failureRate = failures * 100.0 / calls.size();
            if (calls.size() >= 5 && state == State.CLOSED && failureRate >= failureRateThreshold) {
                state = State.OPEN;
                openUntilMillis = now + openSeconds * 1000L;
                openedNow = true;
            }
            return openedNow ? failureRate : null;
        }

        public String stateName() {
            if (state == State.OPEN && System.currentTimeMillis() >= openUntilMillis) {
                return "HALF_OPEN";
            }
            return state.name();
        }
    }

    private final Map<String, Window> windows = new ConcurrentHashMap<>();

    @Override
    public boolean allowRequest(String bucketKey, int openSeconds) {
        Window w = windows.get(bucketKey);
        return w == null || w.allowRequest(openSeconds);
    }

    @Override
    public Double record(String bucketKey, int windowSeconds, int failureRateThreshold, int openSeconds, boolean success) {
        return windows.computeIfAbsent(bucketKey, k -> new Window())
                .record(windowSeconds, failureRateThreshold, openSeconds, success);
    }

    @Override
    public String stateOf(String bucketKey) {
        Window w = windows.get(bucketKey);
        return w == null ? "CLOSED" : w.stateName();
    }

    @Override
    public void evictPolicy(String policyId) {
        windows.keySet().removeIf(k -> k.startsWith(policyId + ":"));
    }
}
