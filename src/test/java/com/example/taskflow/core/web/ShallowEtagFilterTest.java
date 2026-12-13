package com.example.taskflow.core.web;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNotSame;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;

import jakarta.servlet.Filter;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/**
 * The ETag filter buffers only revalidating GETs, and only successful, storable responses get a tag.
 */
class ShallowEtagFilterTest {

    private final Filter filter = new EtagFilterConfig().shallowEtagHeaderFilter();

    @Test
    void plainGetGetsAnEtag() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/v1/catalog");
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain(new jakarta.servlet.http.HttpServlet() {
            @Override
            protected void doGet(
                    jakarta.servlet.http.HttpServletRequest req, jakarta.servlet.http.HttpServletResponse res)
                    throws java.io.IOException {
                res.getWriter().write("[]");
            }
        });

        filter.doFilter(request, response, chain);

        assertNotSame(response, chain.getResponse(), "body is buffered to hash it");
        assertNotNull(response.getHeader("ETag"));
    }

    @Test
    void eventStreamPathIsNotBuffered() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/v1/appointments/events");
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(request, response, chain);

        assertSame(response, chain.getResponse());
        assertNull(response.getHeader("ETag"));

        MockHttpServletRequest encoded = new MockHttpServletRequest("GET", "/api/v1/appointments/%65vents");
        encoded.setServletPath("/api/v1/appointments/events");
        MockHttpServletResponse encodedResponse = new MockHttpServletResponse();
        MockFilterChain encodedChain = new MockFilterChain();

        filter.doFilter(encoded, encodedResponse, encodedChain);

        assertSame(encodedResponse, encodedChain.getResponse());
        assertNull(encodedResponse.getHeader("ETag"));
    }

    @Test
    void eventStreamAcceptHeaderIsNotBuffered() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/v1/catalog");
        request.addHeader("Accept", "text/event-stream");
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(request, response, chain);

        assertSame(response, chain.getResponse());
    }

    @Test
    void actuatorResponsesAreNotBuffered() throws Exception {
        for (String path : new String[] {"/actuator/prometheus", "/actuator/health/readiness"}) {
            MockHttpServletRequest request = new MockHttpServletRequest("GET", path);
            request.setServletPath(path);
            MockHttpServletResponse response = new MockHttpServletResponse();
            MockFilterChain chain = new MockFilterChain();

            filter.doFilter(request, response, chain);

            assertSame(response, chain.getResponse(), path);
            assertNull(response.getHeader("ETag"), path);
        }
    }

    @Test
    void actuatorIsMatchedWithinTheContextPath() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/app/actuator/prometheus");
        request.setContextPath("/app");
        request.setServletPath("/actuator/prometheus");
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(request, response, chain);

        assertSame(response, chain.getResponse());
    }

    @Test
    void catalogEntriesAreMatchedUsingTheDecodedServletPath() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/app/api/v1/catalog/%70roducts");
        request.setContextPath("/app");
        request.setServletPath("/api/v1/catalog/products");
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, servlet(200, "no-cache, public"));

        assertNotNull(response.getHeader("ETag"));
    }

    @Test
    void errorResponsesGetNoEtag() throws Exception {
        for (int status : new int[] {400, 404, 500, 503}) {
            MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/v1/catalog");
            request.addHeader("If-None-Match", "\"anything\"");
            MockHttpServletResponse response = new MockHttpServletResponse();

            filter.doFilter(request, response, servlet(status, null));

            assertNull(response.getHeader("ETag"), "status " + status);
            assertEquals(status, response.getStatus(), "an error is never turned into a 304");
            assertEquals("[]", response.getContentAsString(), "the body is still sent");
        }
    }

    @Test
    void noStoreResponsesOnRevalidatingRoutesGetNoEtag() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/v1/catalog");
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, servlet(200, "no-store"));

        assertNull(response.getHeader("ETag"));
        assertEquals("[]", response.getContentAsString());
    }

    @Test
    void successfulCacheableGetStillGetsAnEtagAndA304() throws Exception {
        MockHttpServletResponse first = new MockHttpServletResponse();
        filter.doFilter(
                new MockHttpServletRequest("GET", "/api/v1/catalog"), first, servlet(200, "max-age=300, public"));
        String etag = first.getHeader("ETag");
        assertNotNull(etag);

        MockHttpServletRequest again = new MockHttpServletRequest("GET", "/api/v1/catalog");
        again.addHeader("If-None-Match", etag);
        MockHttpServletResponse second = new MockHttpServletResponse();
        filter.doFilter(again, second, servlet(200, "max-age=300, public"));

        assertEquals(304, second.getStatus());
    }

    @Test
    void nonRevalidatingReadsAreNotBuffered() throws Exception {
        for (String path : new String[] {
            "/api/v1/auth/me", "/api/v1/appointments", "/api/v1/appointments/calendar", "/api/v1/customer/appointments"
        }) {
            MockHttpServletResponse response = new MockHttpServletResponse();
            MockFilterChain chain = servlet(200, "no-store");

            filter.doFilter(new MockHttpServletRequest("GET", path), response, chain);

            assertSame(response, chain.getResponse(), path);
            assertNull(response.getHeader("ETag"), path);
            assertEquals("[]", response.getContentAsString(), path);
        }
    }

    @Test
    void mutationsAreNotBufferedEvenOnRevalidatingRoutes() throws Exception {
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = servlet(200, null);

        filter.doFilter(new MockHttpServletRequest("POST", "/api/v1/catalog"), response, chain);

        assertSame(response, chain.getResponse());
        assertNull(response.getHeader("ETag"));
        assertEquals("[]", response.getContentAsString());
    }

    private static MockFilterChain servlet(int status, String cacheControl) {
        return new MockFilterChain(new jakarta.servlet.http.HttpServlet() {
            @Override
            protected void service(
                    jakarta.servlet.http.HttpServletRequest req, jakarta.servlet.http.HttpServletResponse res)
                    throws java.io.IOException {
                res.setStatus(status);
                if (cacheControl != null) {
                    res.setHeader("Cache-Control", cacheControl);
                }
                res.getWriter().write("[]");
            }
        });
    }
}
