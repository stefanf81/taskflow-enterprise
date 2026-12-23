package com.example.taskflow.benchmark;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.example.taskflow.core.AsyncConfig;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

/**
 * What the bounded executor of {@link AsyncConfig} does with a burst larger than its 64 threads and
 * 100 queue places: the pool stops growing and the submitting thread runs the rest itself.
 *
 * <p>The burst is submitted without waiting for the tasks. The first version had 50 callers that each
 * waited for their task, so at most 42 tasks were queued and neither limit was ever reached.
 *
 * <p>Run: {@code ./gradlew benchmarkTest --tests "*AsyncExecutorBenchmarkTest*"}
 */
@Tag("benchmark")
class AsyncExecutorBenchmarkTest {

    private static final int BURST = 500;
    private static final long TASK_MILLIS = 50;

    @Test
    void aBurstBeyondPoolAndQueueRunsOnTheCaller() throws Exception {
        ThreadPoolTaskExecutor executor = (ThreadPoolTaskExecutor) new AsyncConfig().getAsyncExecutor();
        try {
            ThreadPoolExecutor pool = executor.getThreadPoolExecutor();
            Thread caller = Thread.currentThread();
            AtomicInteger onCaller = new AtomicInteger();
            AtomicInteger deepestQueue = new AtomicInteger();
            CountDownLatch done = new CountDownLatch(BURST);

            long start = System.nanoTime();
            for (int i = 0; i < BURST; i++) {
                executor.execute(() -> {
                    if (Thread.currentThread() == caller) {
                        onCaller.incrementAndGet();
                    }
                    try {
                        Thread.sleep(TASK_MILLIS);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    }
                    done.countDown();
                });
                deepestQueue.accumulateAndGet(pool.getQueue().size(), Math::max);
            }
            long submitted = System.nanoTime();
            assertTrue(done.await(60, TimeUnit.SECONDS), "every task runs; none is dropped");
            long finished = System.nanoTime();

            System.out.printf(
                    ">>> ASYNC EXECUTOR burst=%d x %d ms  peakPool=%d  deepestQueue=%d  onCaller=%d  "
                            + "submitting=%d ms  total=%d ms%n",
                    BURST,
                    TASK_MILLIS,
                    pool.getLargestPoolSize(),
                    deepestQueue.get(),
                    onCaller.get(),
                    TimeUnit.NANOSECONDS.toMillis(submitted - start),
                    TimeUnit.NANOSECONDS.toMillis(finished - start));
            assertEquals(executor.getMaxPoolSize(), pool.getLargestPoolSize());
            assertEquals(executor.getQueueCapacity(), deepestQueue.get());
            assertTrue(onCaller.get() > 0, "backpressure: the caller had to work");
        } finally {
            executor.shutdown();
        }
    }
}
