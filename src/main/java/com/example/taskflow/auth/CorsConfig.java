package com.example.taskflow.auth;

import java.util.Arrays;
import java.util.List;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

/**
 * Dedicated CORS configuration extracted from {@link SecurityConfig}
 * to keep that class focused on the security filter chain.
 */
@Configuration
class CorsConfig {

    private final String allowedOrigins;

    public CorsConfig(CorsProperties properties) {
        this.allowedOrigins = properties.allowedOrigins();
    }

    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration configuration = new CorsConfiguration();

        List<String> origins = Arrays.stream(allowedOrigins.split(","))
                .map(String::trim)
                .filter(origin -> !origin.isEmpty())
                .toList();
        if (origins.isEmpty() || origins.contains("*")) {
            throw new IllegalStateException(
                    "app.cors.allowed-origins must be a non-empty, comma-separated list of explicit origins "
                            + "when allowCredentials=true.");
        }
        configuration.setAllowedOrigins(origins);
        configuration.setAllowCredentials(true);

        configuration.setAllowedMethods(Arrays.asList("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"));
        configuration.setAllowedHeaders(Arrays.asList(
                "Content-Type", "Authorization", "X-XSRF-TOKEN", "Idempotency-Key", "X-Booking-Email-Code"));
        // No Set-Cookie: it is a forbidden response header name (Fetch standard) that a browser never
        // exposes to scripts, whatever this list says; the browser stores the cookies itself.
        configuration.setExposedHeaders(List.of("X-XSRF-TOKEN", "Retry-After"));

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", configuration);
        return source;
    }
}
