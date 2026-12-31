package com.v3agent.gateway.auth;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ServiceKeyInterceptorTest {

    @Test
    void perServiceKeysRetireLegacySharedKey() throws Exception {
        ServiceKeyInterceptor interceptor = new ServiceKeyInterceptor(
                "legacy-shared", "{\"ai-service\":\"ai-key\"}");

        MockHttpServletRequest legacyRequest = new MockHttpServletRequest();
        legacyRequest.addHeader("X-Service-Key", "legacy-shared");
        MockHttpServletResponse legacyResponse = new MockHttpServletResponse();
        assertFalse(interceptor.preHandle(legacyRequest, legacyResponse, new Object()));
        org.junit.jupiter.api.Assertions.assertEquals(401, legacyResponse.getStatus());

        MockHttpServletRequest serviceRequest = new MockHttpServletRequest();
        serviceRequest.addHeader("X-Service-Key", "ai-key");
        assertTrue(interceptor.preHandle(serviceRequest, new MockHttpServletResponse(), new Object()));
    }

    @Test
    void legacySharedKeyWorksOnlyWhenNoPerServiceMappingExists() throws Exception {
        ServiceKeyInterceptor interceptor = new ServiceKeyInterceptor("legacy-shared", "");
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.addHeader("X-Service-Key", "legacy-shared");

        assertTrue(interceptor.preHandle(request, new MockHttpServletResponse(), new Object()));
    }
}
