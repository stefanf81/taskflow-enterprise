package com.example.taskflow.benchmark;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.example.taskflow.appointment.AppointmentCreateRequest;
import com.example.taskflow.appointment.internal.Appointment;
import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.auth.TestSecurityConfig;
import com.example.taskflow.barber.Barber;
import com.example.taskflow.barber.BarberSchedule;
import com.example.taskflow.barber.internal.BarberRepository;
import com.example.taskflow.barber.internal.BarberScheduleRepository;
import com.example.taskflow.barber.internal.BarberTimeOffRepository;
import com.example.taskflow.catalog.ServiceItem;
import com.example.taskflow.catalog.internal.ServiceItemRepository;
import com.example.taskflow.review.internal.ReviewRepository;
import com.example.taskflow.testsupport.PostgresTestServer;
import com.zaxxer.hikari.HikariDataSource;
import com.zaxxer.hikari.HikariPoolMXBean;
import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.ToDoubleFunction;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Import;
import org.springframework.http.*;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.client.HttpClientErrorException;

/**
 * HIKARICP POOL SIZE SWEEP UNDER VIRTUAL THREADS, on PostgreSQL with the Redis cache, as in production.
 * <p>
 * Each size runs once per round, in an order that rotates and reverses, on a fixed-size pool that is
 * confirmed to have exactly that many connections. The table shows the median round. Until 2026-12-23
 * the sweep never changed the pool ({@code DataSource} is a lazy proxy, not a
 * {@code HikariDataSource}) and ran the sizes once, ascending, so it measured the JVM warming up
 * (BENCHMARKS.md §33, §102).
 * <p>
 * <b>Run</b> (needs Redis on localhost:6379, and Docker or {@code TASKFLOW_TEST_POSTGRES_URL}):
 * <pre>{@code
 *   ./gradlew benchmarkTest --tests *HikariPoolSweepBenchmarkTest
 * }</pre>
 */
@Tag("benchmark")
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {
            "spring.threads.virtual.enabled=true",
            "app.rate-limit.enabled=false",
            "spring.cache.type=redis",
            "spring.datasource.hikari.connection-timeout=4000"
        })
@Import(TestSecurityConfig.class)
class HikariPoolSweepBenchmarkTest {

    static {
        java.lang.System.setProperty("http.maxConnections", "100");
    }

    // -----------------------------------------------------------------------
    //  PARAMETERS
    // -----------------------------------------------------------------------
    static final int BARBER_COUNT = 10;
    static final int SERVICE_COUNT = 10;
    static final int APPOINTMENT_COUNT = 500;
    static final int JVM_WARMUP_REQUESTS = 10_000;
    static final int WARMUP_REQUESTS = 500;
    static final int MEASUREMENT_REQUESTS = 3_000;
    static final int ROUNDS = 6;
    static final int CONCURRENCY = 50;
    static final int BENCHMARK_TIMEOUT_SECONDS = 120;

    /** Pool sizes to sweep — from under-provisioned to generous */
    static final int[] POOL_SIZES = {5, 10, 15, 25, 50};

    // Workload mix (same as VirtualThreadBenchmarkTest)
    private static final double W_APPOINTMENTS = 0.30;
    private static final double W_BARBERS = 0.20;
    private static final double W_CATALOG = 0.20;
    private static final double W_CREATE = 0.30;

    // -----------------------------------------------------------------------
    //  INJECTIONS
    // -----------------------------------------------------------------------
    @DynamicPropertySource
    static void postgres(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", PostgresTestServer::jdbcUrl);
        registry.add("spring.datasource.driver-class-name", () -> "org.postgresql.Driver");
        registry.add("spring.datasource.username", PostgresTestServer::user);
        registry.add("spring.datasource.password", PostgresTestServer::password);
    }

    @Autowired
    private DataSource dataSource;

    @Autowired
    private BarberRepository barberRepository;

    @Autowired
    private ServiceItemRepository serviceItemRepository;

    @Autowired
    private AppointmentRepository appointmentRepository;

    @Autowired
    private ReviewRepository reviewRepository;

    @Autowired
    private BarberTimeOffRepository barberTimeOffRepository;

    @Autowired
    private BarberScheduleRepository barberScheduleRepository;

    @LocalServerPort
    private int port;

    // -----------------------------------------------------------------------
    //  MUTABLE STATE
    // -----------------------------------------------------------------------
    private BenchmarkHttp http;
    private String baseUrl;
    private String accessToken;
    private final Random random = new Random(42);
    /** Requests that failed for another reason than a taken or refused slot. */
    private final AtomicInteger errors = new AtomicInteger();

    private List<String> barberNames;
    private List<String> serviceNames;
    private List<String> times;

    // =========================================================================
    //  SETUP — seed DB, login once (shared for all sweep iterations)
    // =========================================================================

    @BeforeEach
    void setUp() {
        baseUrl = "http://localhost:" + port;
        http = new BenchmarkHttp();

        // Initial seed + login (reseeding happens per-size in the sweep loop)
        seedDatabase();
        loginAndGetToken();
    }

    private void seedDatabase() {
        reviewRepository.deleteAll();
        appointmentRepository.deleteAll();
        barberTimeOffRepository.deleteAll();
        barberScheduleRepository.deleteAll();
        barberRepository.deleteAll();
        serviceItemRepository.deleteAll();

        // Barbers
        List<Barber> barbers = new ArrayList<>(BARBER_COUNT);
        for (int i = 0; i < BARBER_COUNT; i++) {
            barbers.add(new Barber("Barber " + i, "barber" + i + "@example.com", "555-" + String.format("%04d", i)));
        }
        barberRepository.saveAll(barbers);
        barberNames = barbers.stream().map(Barber::getName).toList();

        // Schedules (all days, 08:00-18:00)
        for (Barber barber : barbers) {
            for (int day = 1; day <= 7; day++) {
                BarberSchedule s = new BarberSchedule();
                s.setBarber(barber);
                s.setDayOfWeek(day);
                s.setStartTime(LocalTime.of(8, 0));
                s.setEndTime(LocalTime.of(18, 0));
                barberScheduleRepository.save(s);
            }
        }

        // Services
        String[] cats = {"hair", "beard", "combo", "facial", "other"};
        List<ServiceItem> services = new ArrayList<>(SERVICE_COUNT);
        for (int i = 0; i < SERVICE_COUNT; i++) {
            services.add(new ServiceItem(
                    "Service " + i,
                    BigDecimal.valueOf(20.00 + (i * 5)),
                    15 + (i * 5),
                    cats[i % cats.length],
                    "Service " + i));
        }
        serviceItemRepository.saveAll(services);
        serviceNames = services.stream().map(ServiceItem::getName).toList();

        // Appointments
        List<Appointment> appointments = new ArrayList<>(APPOINTMENT_COUNT);
        String[] statuses = {"PENDING", "APPROVED", "DENIED", "CANCELLED"};
        String[] tSlots = {"09:00", "10:00", "11:00", "13:00", "14:00", "15:00", "16:00"};
        times = List.of(tSlots);
        LocalDate baseDate = LocalDate.of(2026, 6, 1);
        for (int i = 0; i < APPOINTMENT_COUNT; i++) {
            Barber b = barbers.get(i % BARBER_COUNT);
            ServiceItem sv = services.get(i % SERVICE_COUNT);
            Appointment a = new Appointment(
                    "Customer " + i,
                    "c" + i + "@t.com",
                    "+1-555-" + i,
                    b.getName(),
                    baseDate.plusDays(i / (BARBER_COUNT * 2)),
                    tSlots[i % tSlots.length],
                    sv.getName());
            a.setBarber(b);
            a.setService(sv);
            a.setStatus(statuses[i % statuses.length]);
            appointments.add(a);
        }
        appointmentRepository.saveAll(appointments);
    }

    private void loginAndGetToken() {
        Map<String, String> body = Map.of("username", "admin", "password", "admin-password");
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        HttpEntity<Map<String, String>> req = new HttpEntity<>(body, headers);

        ResponseEntity<String> resp = http.postForEntity(baseUrl + "/api/v1/auth/login", req, String.class);
        assertTrue(resp.getStatusCode().is2xxSuccessful(), "Login failed");

        List<String> cookies = resp.getHeaders().get("Set-Cookie");
        if (cookies != null) {
            for (String c : cookies) {
                if (c.startsWith("access_token=")) {
                    accessToken = c.substring("access_token=".length());
                    int semi = accessToken.indexOf(';');
                    if (semi > 0) accessToken = accessToken.substring(0, semi);
                    break;
                }
            }
        }
        if (accessToken == null) accessToken = resp.getBody();
        assertTrue(accessToken != null && !accessToken.isBlank(), "No token");
    }

    // =========================================================================
    //  SWEEP BENCHMARK
    // =========================================================================

    /** One size in one round. */
    private record Sample(
            double throughput, double avgMs, double p95Ms, double p99Ms, int peakActive, int peakWaiting) {}

    @Test
    void sweepHikariPoolSizes() throws Exception {
        HikariDataSource hikari = dataSource.unwrap(HikariDataSource.class);
        runLoad(JVM_WARMUP_REQUESTS);

        Map<Integer, List<Sample>> samples = new TreeMap<>();
        for (int round = 0; round < ROUNDS; round++) {
            List<Integer> order =
                    new ArrayList<>(Arrays.stream(POOL_SIZES).boxed().toList());
            Collections.rotate(order, round / 2);
            if (round % 2 == 1) {
                Collections.reverse(order);
            }
            for (int size : order) {
                resize(hikari, size);
                seedDatabase();
                runLoad(WARMUP_REQUESTS);
                samples.computeIfAbsent(size, key -> new ArrayList<>()).add(measure(hikari));
                assertEquals(size, hikari.getHikariPoolMXBean().getTotalConnections(), "pool size while measured");
            }
        }

        System.out.println("\n  HIKARICP POOL SIZE SWEEP: virtual threads, PostgreSQL, " + CONCURRENCY
                + " users, median of " + ROUNDS + " rounds of " + MEASUREMENT_REQUESTS + " requests");
        System.out.printf(
                "  %-6s %10s %21s %9s %9s %9s %12s %13s%n",
                "Pool", "req/s", "(min-max)", "avg ms", "p95 ms", "p99 ms", "peak active", "peak waiting");
        samples.forEach((size, runs) -> System.out.printf(
                "  %-6d %10.0f %21s %9.1f %9.1f %9.1f %12.0f %13.0f%n",
                size,
                median(runs, Sample::throughput),
                String.format(
                        "(%.0f-%.0f)",
                        runs.stream().mapToDouble(Sample::throughput).min().orElseThrow(),
                        runs.stream().mapToDouble(Sample::throughput).max().orElseThrow()),
                median(runs, Sample::avgMs),
                median(runs, Sample::p95Ms),
                median(runs, Sample::p99Ms),
                median(runs, Sample::peakActive),
                median(runs, Sample::peakWaiting)));
        assertEquals(0, errors.get(), "failed requests");
    }

    /** A fixed-size pool of {@code size}, as in production, with every connection already open. */
    private static void resize(HikariDataSource hikari, int size) throws SQLException {
        hikari.setMinimumIdle(Math.min(size, hikari.getMaximumPoolSize()));
        hikari.setMaximumPoolSize(size);
        hikari.setMinimumIdle(size);
        HikariPoolMXBean pool = hikari.getHikariPoolMXBean();
        pool.softEvictConnections();
        // Holding them all at once makes the pool open them now instead of at its next 30 s check.
        List<Connection> all = new ArrayList<>();
        for (int i = 0; i < size; i++) {
            all.add(hikari.getConnection());
        }
        for (Connection connection : all) {
            connection.close();
        }
        assertEquals(size, pool.getTotalConnections(), "pool size after resizing");
    }

    private Sample measure(HikariDataSource hikari) throws InterruptedException {
        HikariPoolMXBean pool = hikari.getHikariPoolMXBean();
        AtomicInteger active = new AtomicInteger();
        AtomicInteger waiting = new AtomicInteger();
        Thread sampler = Thread.ofPlatform().daemon().start(() -> {
            try {
                while (true) {
                    active.accumulateAndGet(pool.getActiveConnections(), Math::max);
                    waiting.accumulateAndGet(pool.getThreadsAwaitingConnection(), Math::max);
                    Thread.sleep(2);
                }
            } catch (InterruptedException e) {
                // measured
            }
        });
        long start = System.nanoTime();
        long[] latencies = runLoad(MEASUREMENT_REQUESTS);
        double seconds = (System.nanoTime() - start) / 1e9;
        sampler.interrupt();
        sampler.join();
        Arrays.sort(latencies);
        return new Sample(
                latencies.length / seconds,
                Arrays.stream(latencies).average().orElseThrow() / 1e6,
                percentile(latencies, 95) / 1e6,
                percentile(latencies, 99) / 1e6,
                active.get(),
                waiting.get());
    }

    private static double median(List<Sample> runs, ToDoubleFunction<Sample> value) {
        double[] sorted = runs.stream().mapToDouble(value).sorted().toArray();
        int middle = sorted.length / 2;
        return sorted.length % 2 == 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    }

    // =========================================================================
    //  LOAD GENERATOR
    // =========================================================================

    /** Latency in nanoseconds of each of {@code count} requests from {@link #CONCURRENCY} clients. */
    private long[] runLoad(int count) throws InterruptedException {
        long[] latencies = new long[count];
        AtomicInteger next = new AtomicInteger();
        try (ExecutorService clients = Executors.newFixedThreadPool(CONCURRENCY)) {
            for (int client = 0; client < CONCURRENCY; client++) {
                clients.submit(() -> {
                    for (int i = next.getAndIncrement(); i < count; i = next.getAndIncrement()) {
                        long start = System.nanoTime();
                        try {
                            executeRandomRequest();
                        } catch (RuntimeException e) {
                            errors.incrementAndGet();
                            System.err.println("  request failed: " + e);
                        }
                        latencies[i] = System.nanoTime() - start;
                    }
                });
            }
            clients.shutdown();
            assertTrue(clients.awaitTermination(BENCHMARK_TIMEOUT_SECONDS, TimeUnit.SECONDS), "load timed out");
        }
        return latencies;
    }

    private void executeRandomRequest() {
        double r = random.nextDouble();
        if (r < W_APPOINTMENTS) {
            getAppointments();
        } else if (r < W_APPOINTMENTS + W_BARBERS) {
            getBarbers();
        } else if (r < W_APPOINTMENTS + W_BARBERS + W_CATALOG) {
            getCatalog();
        } else {
            createAppointment();
        }
    }

    // -----------------------------------------------------------------------
    //  ENDPOINTS
    // -----------------------------------------------------------------------

    private void getAppointments() {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(accessToken);
        ResponseEntity<String> r = http.exchange(
                baseUrl + "/api/v1/appointments?page=0&size=10&status=PENDING",
                HttpMethod.GET,
                new HttpEntity<>(headers),
                String.class);
        if (!r.getStatusCode().is2xxSuccessful()) System.err.println("  GET apps failed: " + r.getStatusCode());
    }

    private void getBarbers() {
        ResponseEntity<String> r = http.getForEntity(baseUrl + "/api/v1/barbers", String.class);
        if (!r.getStatusCode().is2xxSuccessful()) System.err.println("  GET barbers failed: " + r.getStatusCode());
    }

    private void getCatalog() {
        ResponseEntity<String> r = http.getForEntity(baseUrl + "/api/v1/catalog", String.class);
        if (!r.getStatusCode().is2xxSuccessful()) System.err.println("  GET catalog failed: " + r.getStatusCode());
    }

    private void createAppointment() {
        String barberName = barberNames.get(random.nextInt(barberNames.size()));
        String serviceName = serviceNames.get(random.nextInt(serviceNames.size()));
        String time = times.get(random.nextInt(times.size()));
        // Must be in the future and within the 90-day booking window to reach the DB write path.
        LocalDate date = LocalDate.now().plusDays(1 + random.nextInt(60));
        String cid = UUID.randomUUID().toString().substring(0, 8);

        AppointmentCreateRequest body = new AppointmentCreateRequest(
                "BM-" + cid, "bm-" + cid + "@t.com", "+1-555-" + cid, barberName, date, time, serviceName);

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        try {
            http.exchange(
                    baseUrl + "/api/v1/appointments", HttpMethod.POST, new HttpEntity<>(body, headers), String.class);
        } catch (HttpClientErrorException.Conflict | HttpClientErrorException.BadRequest e) {
            // the random slot is taken, or the barber is closed: a normal answer that used the database
        }
    }

    // -----------------------------------------------------------------------
    //  UTILITY
    // -----------------------------------------------------------------------

    private static long percentile(long[] sorted, int pct) {
        return sorted[Math.max(0, (int) Math.ceil(pct / 100.0 * sorted.length) - 1)];
    }
}
