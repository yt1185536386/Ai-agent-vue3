package com.v3agent.gateway.invoke;

import com.v3agent.gateway.common.BizException;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClientResponseException;

import java.io.IOException;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class InvokeServiceTest {

    @Test
    void retriesOnlyTransientFailures() {
        assertTrue(InvokeService.isRetryable(new ResourceAccessException("connection reset")));
        assertTrue(InvokeService.isRetryable(new IOException("broken pipe")));
        assertTrue(InvokeService.isRetryable(response(429)));
        assertTrue(InvokeService.isRetryable(response(503)));
        assertTrue(InvokeService.isRetryable(new BizException(503, 503, "circuit open")));
    }

    @Test
    void doesNotRetryBusinessOrAuthFailures() {
        assertFalse(InvokeService.isRetryable(response(400)));
        assertFalse(InvokeService.isRetryable(response(401)));
        assertFalse(InvokeService.isRetryable(response(403)));
        assertFalse(InvokeService.isRetryable(response(404)));
        assertFalse(InvokeService.isRetryable(new IllegalArgumentException("bad arguments")));
    }

    @Test
    void findsNestedRetryableCause() {
        RuntimeException wrapped = new RuntimeException("invoke failed", response(502));
        assertTrue(InvokeService.isRetryable(wrapped));
    }

    private RestClientResponseException response(int status) {
        return new RestClientResponseException(
                "upstream", status, "status", null, new byte[0], null);
    }
}
