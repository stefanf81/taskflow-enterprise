package com.example.taskflow.core.web;

import jakarta.servlet.Filter;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Set;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.filter.ShallowEtagHeaderFilter;

/**
 * ETags for GET endpoints with a revalidating {@code Cache-Control} tier, so unchanged responses
 * can answer {@code 304}. The controllers set those tiers (see {@code docs/agents/backend.md}).
 */
@Configuration
class EtagFilterConfig {

    private static final String CATALOG_ENTRY_PREFIX = "/api/v1/catalog/";
    private static final Set<String> REVALIDATING_PATHS = Set.of(
            "/api/v1/catalog",
            "/api/v1/barbers",
            "/api/v1/appointments/public/shop",
            "/api/v1/appointments/public/busy-slots",
            "/api/v1/reviews/public/barber-ratings");

    @Bean
    public Filter shallowEtagHeaderFilter() {
        return new ShallowEtagHeaderFilter() {
            /**
             * Spring checks ETag eligibility after buffering the body. Skip non-revalidating
             * endpoints up front so mutations, no-store reads, Actuator and SSE can write directly.
             */
            @Override
            protected boolean shouldNotFilter(HttpServletRequest request) {
                if (!"GET".equals(request.getMethod())) {
                    return true;
                }
                String accept = request.getHeader("Accept");
                return (accept != null && accept.contains("text/event-stream"))
                        || !isRevalidatingPath(RateLimiterConfig.requestPath(request));
            }
        };
    }

    private static boolean isRevalidatingPath(String path) {
        // The catalog also revalidates /{id}, /retired and /products.
        return REVALIDATING_PATHS.contains(path)
                || (path.startsWith(CATALOG_ENTRY_PREFIX)
                        && path.length() > CATALOG_ENTRY_PREFIX.length()
                        && path.indexOf('/', CATALOG_ENTRY_PREFIX.length()) == -1);
    }
}
