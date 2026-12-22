package com.example.taskflow.auth;

import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.observation.ObservationRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.data.redis.autoconfigure.observation.LettuceObservationAutoConfiguration;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationContext;
import org.springframework.security.config.observation.SecurityObservationSettings;
import org.springframework.security.web.FilterChainProxy;
import org.springframework.security.web.ObservationFilterChainDecorator;
import org.springframework.test.util.ReflectionTestUtils;

/**
 * {@code management.observations.enable.*=false} only turns each observation into a no-op; the
 * wrappers that create them stay on every request (BENCHMARKS.md §99). They must not be there.
 */
@SpringBootTest(properties = {"app.rate-limit.enabled=false", "app.schedulers.enabled=false"})
class ObservationOverheadIntegrationTest {

    @Autowired
    private ApplicationContext context;

    @Test
    void springSecurityWrapsNoFilterInAnObservation() {
        // With a no-op registry Spring Security would skip the wrappers anyway and prove nothing.
        assertThat(context.getBean(ObservationRegistry.class).isNoop()).isFalse();

        SecurityObservationSettings settings = context.getBean(SecurityObservationSettings.class);
        assertThat(settings.shouldObserveRequests()).isFalse();
        assertThat(settings.shouldObserveAuthentications()).isFalse();
        assertThat(settings.shouldObserveAuthorizations()).isFalse();

        FilterChainProxy proxy = context.getBean(FilterChainProxy.class);
        assertThat(ReflectionTestUtils.getField(proxy, "filterChainDecorator"))
                .isNotNull()
                .isNotInstanceOf(ObservationFilterChainDecorator.class);
    }

    @Test
    void lettuceIsNotInstrumented() {
        assertThat(context.getBeansOfType(LettuceObservationAutoConfiguration.class))
                .isEmpty();
    }
}
