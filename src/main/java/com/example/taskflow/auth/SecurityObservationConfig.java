package com.example.taskflow.auth;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.observation.SecurityObservationSettings;

/**
 * Turns Spring Security's observations off at the source. With
 * {@code management.observations.enable.spring.security=false} alone, every filter of the chain is
 * still wrapped and builds two event objects per request for a no-op observation (BENCHMARKS.md §99).
 * HTTP server metrics and traces do not come from here and are unaffected.
 */
@Configuration(proxyBeanMethods = false)
class SecurityObservationConfig {

    @Bean
    static SecurityObservationSettings securityObservationSettings() {
        return SecurityObservationSettings.noObservations();
    }
}
