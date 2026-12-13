package com.example.taskflow.core.cache;

import io.micrometer.core.instrument.FunctionCounter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Tag;
import io.micrometer.core.instrument.TimeGauge;
import io.micrometer.core.instrument.binder.MeterBinder;
import java.util.concurrent.TimeUnit;
import org.springframework.boot.cache.metrics.CacheMeterBinderProvider;
import org.springframework.boot.cache.metrics.RedisCacheMetrics;
import org.springframework.cache.Cache;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.data.redis.cache.RedisCache;

/**
 * Micrometer cache metrics ({@code cache.gets{result=hit|miss}}, {@code cache.puts},
 * {@code cache.removals} (evictions), per {@code cache} and {@code cacheManager} tag) for the Redis caches.
 *
 * <p>Spring Boot binds them for every cache of a {@code CacheManager} bean, but only for caches it
 * recognises, and {@link CacheConfig} wraps each Redis cache twice ({@link SingleFlightCacheManager},
 * {@link RedisBackoffCacheManager}): Boot saw neither wrapper as a Redis cache and bound nothing, so
 * cache efficiency was invisible in Prometheus
 * (https://github.com/stefanf81/taskflow-enterprise/issues/228). This provider unwraps them and
 * uses Boot's Redis metrics with the batched deletions included. The counters need
 * {@code spring.cache.redis.enable-statistics=true} (set in the prod profile); without it they stay
 * at zero. Statistics describe this JVM's calls, not the shared Redis, so sum over replicas.
 * An uncontended cold load counts two misses: the initial read and the read-through under the
 * {@link SingleFlightCacheManager} lock. Waiting replicas may also poll, so the hit ratio is conservative.
 */
@Configuration(proxyBeanMethods = false)
class CacheMetricsConfig {

    @Bean
    CacheMeterBinderProvider<SingleFlightCacheManager.SingleFlightCache> wrappedRedisCacheMeterBinderProvider(
            Environment environment) {
        return new WrappedRedisCacheMeterBinderProvider(
                environment.getProperty("spring.cache.redis.enable-statistics", Boolean.class, false));
    }

    /** Named class, not a lambda: Boot picks the provider for a cache by its generic type. */
    static final class WrappedRedisCacheMeterBinderProvider
            implements CacheMeterBinderProvider<SingleFlightCacheManager.SingleFlightCache> {

        private final boolean trackBatchEvictions;

        WrappedRedisCacheMeterBinderProvider(boolean trackBatchEvictions) {
            this.trackBatchEvictions = trackBatchEvictions;
        }

        @Override
        public MeterBinder getMeterBinder(SingleFlightCacheManager.SingleFlightCache cache, Iterable<Tag> tags) {
            if (!(redisCache(cache) instanceof RedisCache redisCache)) {
                return null;
            }
            if (trackBatchEvictions && cache.getDelegate() instanceof RedisBackoffCacheManager.BackoffCache backoff) {
                return new RedisCacheMetrics(redisCache, tags) {
                    @Override
                    protected void bindImplementationSpecificMetrics(MeterRegistry registry) {
                        // Keep Boot's Redis-specific meter names and tags, including batched removals
                        // in the writer's existing per-key count.
                        FunctionCounter.builder(
                                        "cache.removals",
                                        redisCache,
                                        redis -> redis.getStatistics().getDeletes() + backoff.getBatchEvictions())
                                .tags(getTagsWithCacheName())
                                .description("Cache removals")
                                .register(registry);
                        FunctionCounter.builder(
                                        "cache.gets",
                                        redisCache,
                                        redis -> redis.getStatistics().getPending())
                                .tags(getTagsWithCacheName())
                                .tag("result", "pending")
                                .description("The number of pending requests")
                                .register(registry);
                        TimeGauge.builder(
                                        "cache.lock.duration",
                                        redisCache,
                                        TimeUnit.NANOSECONDS,
                                        redis -> redis.getStatistics().getLockWaitDuration(TimeUnit.NANOSECONDS))
                                .tags(getTagsWithCacheName())
                                .description("The time the cache has spent waiting on a lock")
                                .register(registry);
                    }
                };
            }
            return new RedisCacheMetrics(redisCache, tags);
        }

        /** The Redis cache beneath the decorators, or whatever else the chain ends in. */
        static Cache redisCache(Cache cache) {
            Cache current = cache;
            while (true) {
                if (current instanceof SingleFlightCacheManager.SingleFlightCache singleFlight) {
                    current = singleFlight.getDelegate();
                } else if (current instanceof RedisBackoffCacheManager.BackoffCache backoff) {
                    current = backoff.getDelegate();
                } else {
                    return current;
                }
            }
        }
    }
}
