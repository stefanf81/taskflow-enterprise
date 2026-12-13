package com.example.taskflow.core.cache;

import com.example.taskflow.core.SharedStateStore;
import com.example.taskflow.core.redis.RedisBackoff;
import com.example.taskflow.core.redis.RedisConnectionRecovery;
import java.time.Duration;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
import org.springframework.boot.cache.autoconfigure.RedisCacheManagerBuilderCustomizer;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.data.redis.cache.BatchStrategies;
import org.springframework.data.redis.cache.RedisCacheConfiguration;
import org.springframework.data.redis.cache.RedisCacheManager;
import org.springframework.data.redis.cache.RedisCacheManager.RedisCacheManagerBuilder;
import org.springframework.data.redis.cache.RedisCacheWriter;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.serializer.JacksonJsonRedisSerializer;
import org.springframework.data.redis.serializer.RedisSerializationContext;
import org.springframework.data.redis.serializer.RedisSerializer;
import org.springframework.data.redis.serializer.SerializationException;
import org.springframework.data.redis.serializer.StringRedisSerializer;
import tools.jackson.databind.JavaType;
import tools.jackson.databind.json.JsonMapper;

/**
 * Redis-backed cache configuration.
 *
 * <p>Every production cache stores one known value type and gets a <b>typed</b> Jackson 3
 * serializer from its own module ({@link #listCache}, {@link #cache}): the JSON carries no type ids,
 * so nothing in Redis can choose which class is instantiated. Against the former generic Jackson 2
 * serializer (default typing + allow-list) this read the 5-service catalog in 2.6-3.0 µs instead of
 * 6.3-8.2 µs, busy slots in 0.3 µs instead of 1.0 µs, and stores 35-55% fewer bytes. A value that
 * cannot be read (e.g. still in the old format right after a deploy) is a miss, see
 * {@link #typedValueSerializer(JavaType)}.
 *
 * <p>There is no generic fallback: a cache name without its own configuration is not created on
 * demand, and the defaults refuse to serialize ({@link #UNCONFIGURED_VALUE_SERIALIZER}).
 */
@Configuration
public class CacheConfig {

    private static final Logger log = LoggerFactory.getLogger(CacheConfig.class);

    /**
     * Jackson 3 mapper for typed cache values. Deliberately not the web mapper: the stored format
     * must not change with {@code spring.jackson.*} settings.
     */
    private static final JsonMapper CACHE_MAPPER = JsonMapper.builder().build();

    /** A cache whose values are always a {@code List<elementType>}. */
    public static RedisCacheConfiguration listCache(Duration ttl, Class<?> elementType) {
        return cache(
                ttl,
                typedValueSerializer(CACHE_MAPPER.getTypeFactory().constructCollectionType(List.class, elementType)));
    }

    /** TTL, String keys, no null values and the given value serializer. */
    public static RedisCacheConfiguration cache(Duration ttl, RedisSerializer<?> valueSerializer) {
        return RedisCacheConfiguration.defaultCacheConfig()
                .entryTtl(ttl)
                .disableCachingNullValues()
                .serializeKeysWith(
                        RedisSerializationContext.SerializationPair.fromSerializer(new StringRedisSerializer()))
                .serializeValuesWith(RedisSerializationContext.SerializationPair.fromSerializer(valueSerializer));
    }

    public static <T> RedisSerializer<T> typedValueSerializer(Class<T> type) {
        return typedValueSerializer(CACHE_MAPPER.constructType(type));
    }

    /** Removes known string keys before returning, without scanning or evicting unrelated entries. */
    public static void evictKeys(Cache cache, List<String> keys) {
        Cache target =
                cache instanceof SingleFlightCacheManager.SingleFlightCache flight ? flight.getDelegate() : cache;
        if (target instanceof RedisBackoffCacheManager.BackoffCache backoff) {
            backoff.evictKeys(keys);
        } else {
            keys.forEach(cache::evictIfPresent);
        }
    }

    /**
     * Typed serializer whose unreadable values read as {@code null}: a miss for {@code get(key)}, and
     * {@link RedisBackoffCacheManager} loads and overwrites such an entry on {@code get(key, loader)}
     * (the Redis writer itself returns the stored bytes without calling the loader). Thrown instead,
     * the error would count as a Redis failure (Redis then skipped for every cache for a while), and
     * an entry in an older format would keep failing until its TTL ran out.
     */
    public static <T> RedisSerializer<T> typedValueSerializer(JavaType type) {
        RedisSerializer<T> typed = new JacksonJsonRedisSerializer<>(CACHE_MAPPER, type);
        return new RedisSerializer<>() {
            @Override
            public byte[] serialize(T value) {
                return typed.serialize(value);
            }

            @Override
            public T deserialize(byte[] bytes) {
                try {
                    return typed.deserialize(bytes);
                } catch (SerializationException e) {
                    log.debug("Unreadable {} cache value, treated as a miss: {}", type, e.getMessage());
                    return null;
                }
            }
        };
    }

    /**
     * Value serializer of the cache defaults. Every production cache registers its own typed
     * configuration, and caches are not created on demand, so this is reached only if a cache name
     * is added to the defaults without a configuration of its own. Failing then is safer than a
     * serializer that lets stored data choose the class.
     */
    static final RedisSerializer<Object> UNCONFIGURED_VALUE_SERIALIZER = new RedisSerializer<>() {
        @Override
        public byte[] serialize(Object value) {
            throw unconfigured();
        }

        @Override
        public Object deserialize(byte[] bytes) {
            throw unconfigured();
        }

        private IllegalStateException unconfigured() {
            return new IllegalStateException("This Redis cache has no typed value configuration; register one "
                    + "with a RedisCacheManagerBuilderCustomizer (CacheConfig.listCache/cache)");
        }
    };

    /**
     * BKG-7: wraps the Redis cache manager (only) in a {@link SingleFlightCacheManager}. Spring Data
     * Redis' default non-locking writer ignores {@code @Cacheable(sync = true)}, so without this a
     * cold or just-evicted key is loaded once per concurrent request. The decorator serialises loads
     * per (cache, key) inside this JVM, and with {@code app.state.store=redis} and
     * {@code app.cache.single-flight.distributed-lease-enabled=true} also across replicas through a
     * per-key Redis lease ({@link RedisCacheLoadLock}, taken on misses only; lease
     * {@code app.cache.single-flight.lock-lease-ms}, default 10 s; a caller that lost the lease waits
     * at most {@code app.cache.single-flight.max-wait-ms}, default 5 s, before loading itself). Any
     * Redis error on the lease falls back to the per-JVM behaviour. Beneath it,
     * {@link RedisBackoffCacheManager} keeps reads off Redis for a few seconds after a cache command
     * failed (loaders run directly); the lease shares that back-off, so a Redis outage costs one
     * command timeout per interval rather than one per request. The dev/test {@code simple}
     * manager already serialises and is left untouched.
     *
     * <p>Static so the post-processor is available early without instantiating this configuration;
     * the Redis template is looked up lazily on the first miss, never during startup. The cache
     * commands' failures also feed the shared {@link RedisConnectionRecovery}, resolved when the
     * Redis cache manager is wrapped.
     */
    @Bean
    public static BeanPostProcessor singleFlightCacheManagerPostProcessor(
            Environment environment,
            ObjectProvider<StringRedisTemplate> redisTemplate,
            ObjectProvider<RedisConnectionRecovery> connectionRecovery) {
        SingleFlightProperties singleFlight = SingleFlightProperties.bind(environment);
        boolean sharedLease = singleFlight.distributedLeaseEnabled() && SharedStateStore.isRedis(environment);
        Duration lease = singleFlight.lockLease();
        Duration maxWait = singleFlight.maxWait();
        return new BeanPostProcessor() {
            @Override
            public Object postProcessAfterInitialization(Object bean, String beanName) {
                if (!(bean instanceof RedisCacheManager redis)) {
                    return bean;
                }
                RedisBackoff backoff = new RedisBackoff("Redis cache", connectionRecovery.getIfAvailable());
                SingleFlightCacheManager.DistributedLoadLock lock =
                        sharedLease ? new RedisCacheLoadLock(redisTemplate::getObject, lease, backoff) : null;
                return wrap(redis, lock, maxWait, backoff);
            }
        };
    }

    static BeanPostProcessor singleFlightCacheManagerPostProcessor(
            Environment environment, ObjectProvider<StringRedisTemplate> redisTemplate) {
        return singleFlightCacheManagerPostProcessor(
                environment,
                redisTemplate,
                new StaticListableBeanFactory().getBeanProvider(RedisConnectionRecovery.class));
    }

    static BeanPostProcessor singleFlightPostProcessor(
            SingleFlightCacheManager.DistributedLoadLock lock, Duration maxWait) {
        return singleFlightPostProcessor(lock, maxWait, new RedisBackoff("Redis cache"));
    }

    static BeanPostProcessor singleFlightPostProcessor(
            SingleFlightCacheManager.DistributedLoadLock lock, Duration maxWait, RedisBackoff backoff) {
        return new BeanPostProcessor() {
            @Override
            public Object postProcessAfterInitialization(Object bean, String beanName) {
                return bean instanceof RedisCacheManager redis ? wrap(redis, lock, maxWait, backoff) : bean;
            }
        };
    }

    private static CacheManager wrap(
            RedisCacheManager redis,
            SingleFlightCacheManager.DistributedLoadLock lock,
            Duration maxWait,
            RedisBackoff backoff) {
        return new SingleFlightCacheManager(new RedisBackoffCacheManager(redis, backoff), lock, maxWait);
    }

    static final int CLEAR_SCAN_BATCH = 1000;

    /**
     * {@code @CacheEvict(allEntries = true)} clears a cache by pattern. The default writer finds the
     * keys with {@code KEYS}, which blocks Redis while it walks the whole database - not only the
     * cache entries but every rate-limit bucket, revocation, login counter and lease in it.
     * {@code SCAN} walks it in steps of 1000 keys between which other commands run. The writer is
     * otherwise the default one (non-locking); the decorators above wrap the resulting manager.
     */
    @Bean
    public RedisCacheManagerBuilderCustomizer scanningCacheWriterCustomizer(
            ObjectProvider<RedisConnectionFactory> connectionFactory) {
        return builder -> builder.cacheWriter(scanningCacheWriter(connectionFactory.getObject()));
    }

    static RedisCacheWriter scanningCacheWriter(RedisConnectionFactory connectionFactory) {
        return RedisCacheWriter.nonLockingRedisCacheWriter(connectionFactory, BatchStrategies.scan(CLEAR_SCAN_BATCH));
    }

    /**
     * Defaults for a cache without a configuration of its own. Each feature module registers its
     * caches with a {@code RedisCacheManagerBuilderCustomizer}; any other name is refused.
     */
    @Bean
    public RedisCacheConfiguration cacheConfiguration() {
        return cache(Duration.ofMinutes(10), UNCONFIGURED_VALUE_SERIALIZER);
    }

    /** {@code @Cacheable} on an unregistered name fails at its first use instead of using the defaults. */
    @Bean
    public RedisCacheManagerBuilderCustomizer registeredCachesOnly() {
        return RedisCacheManagerBuilder::disableCreateOnMissingCache;
    }
}
