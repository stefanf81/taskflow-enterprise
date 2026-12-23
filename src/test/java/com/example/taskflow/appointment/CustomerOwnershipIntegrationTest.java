package com.example.taskflow.appointment;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.is;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.auth.internal.UserRepository;
import com.example.taskflow.barber.Barber;
import com.example.taskflow.barber.BarberSchedule;
import com.example.taskflow.barber.internal.BarberRepository;
import com.example.taskflow.barber.internal.BarberScheduleRepository;
import com.example.taskflow.barber.internal.BarberTimeOffRepository;
import com.example.taskflow.catalog.ServiceItem;
import com.example.taskflow.catalog.internal.ServiceItemRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.math.BigDecimal;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/**
 * Booking ownership at the HTTP boundary: an account sees the guest bookings made with its email once
 * it has proven that it owns the address, and never another customer's. The cross-customer cancel must
 * fail without deleting the row.
 *
 * <p>Issue #215 (ADR-025): ownership is still bound to the address, so an account registered with
 * someone else's address (no proof of the mailbox) must neither see nor cancel that person's bookings.
 * The customer endpoints answer 403 until the e-mailed code is entered.
 */
@SpringBootTest(properties = {"app.rate-limit.enabled=false"})
@AutoConfigureMockMvc
class CustomerOwnershipIntegrationTest {

    private static final String BARBER = "Ownership Barber";
    private static final String SERVICE = "Ownership Cut";

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private AppointmentRepository appointmentRepository;

    @Autowired
    private BarberRepository barberRepository;

    @Autowired
    private BarberScheduleRepository barberScheduleRepository;

    @Autowired
    private BarberTimeOffRepository barberTimeOffRepository;

    @Autowired
    private ServiceItemRepository serviceItemRepository;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private CacheManager cacheManager;

    @Autowired
    private com.example.taskflow.notification.internal.NotificationOutboxRepository outboxRepository;

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Autowired
    private com.example.taskflow.review.internal.ReviewRepository reviewRepository;

    @BeforeEach
    void setUp() {
        // reviews.appointment_id is ON DELETE RESTRICT (V27): delete the seeded reviews first
        reviewRepository.deleteAll();
        appointmentRepository.deleteAll();
        barberTimeOffRepository.deleteAll();
        userRepository.deleteAll();
        Cache busySlots = cacheManager.getCache("busySlots");
        if (busySlots != null) {
            busySlots.clear();
        }
        ensureBarber();
        ensureService();
    }

    private void ensureBarber() {
        if (barberRepository.findByName(BARBER).isPresent()) {
            return;
        }
        Barber barber = barberRepository.save(new Barber(BARBER, "ownership@taskflow.com", "555-0100"));
        for (int day = 1; day <= 6; day++) {
            BarberSchedule schedule = new BarberSchedule();
            schedule.setBarber(barber);
            schedule.setDayOfWeek(day);
            schedule.setStartTime(LocalTime.of(9, 0));
            schedule.setEndTime(LocalTime.of(17, 0));
            barberScheduleRepository.save(schedule);
        }
    }

    private void ensureService() {
        if (serviceItemRepository.findByName(SERVICE).isEmpty()) {
            serviceItemRepository.save(new ServiceItem(SERVICE, new BigDecimal("25.00"), 30, "hair", ""));
        }
    }

    private LocalDate nextWorkingDate() {
        LocalDate date = LocalDate.now().plusDays(1);
        while (date.getDayOfWeek() == DayOfWeek.SUNDAY) {
            date = date.plusDays(1);
        }
        return date;
    }

    private String guestBooking(String email, String time) throws Exception {
        Map<String, Object> request = new HashMap<>();
        request.put("customerName", "Victim Customer");
        request.put("customerEmail", email);
        request.put("customerPhone", "555-0111");
        request.put("barberName", BARBER);
        request.put("bookingDate", nextWorkingDate().toString());
        request.put("bookingTime", time);
        request.put("serviceType", SERVICE);

        String body = mockMvc.perform(post("/api/v1/appointments")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(request)))
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString();
        return objectMapper.readTree(body).get("publicId").asText();
    }

    private void register(String email, String password) throws Exception {
        Map<String, Object> request = new HashMap<>();
        request.put("fullName", "Registered " + email);
        request.put("email", email);
        request.put("password", password);
        request.put("phone", "555-0222");
        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(request)))
                .andExpect(status().isCreated());
    }

    private String login(String email, String password) throws Exception {
        Map<String, String> request = new HashMap<>();
        request.put("username", email);
        request.put("password", password);
        return "Bearer "
                + mockMvc.perform(post("/api/v1/auth/login")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(objectMapper.writeValueAsString(request)))
                        .andExpect(status().isOk())
                        .andReturn()
                        .getResponse()
                        .getCookie("access_token")
                        .getValue();
    }

    /** Enters the code e-mailed to {@code email} for the signed-in account. */
    private void verifyEmail(String token, String email) throws Exception {
        mockMvc.perform(post("/api/v1/auth/verify-email")
                        .header("Authorization", token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "code",
                                com.example.taskflow.testsupport.VerificationCodes.latestFor(
                                        outboxRepository, email)))))
                .andExpect(status().isNoContent());
    }

    /**
     * The attack in issue #215: someone registers the address a guest booked with, without access to
     * that mailbox. Before the fix they saw the guest's bookings (name, phone, dates) and could cancel them.
     */
    @Test
    void anAccountThatCannotProveTheAddress_neitherSeesNorCancelsTheGuestsBookings() throws Exception {
        String publicId = guestBooking("victim@example.com", "10:00");
        register("victim@example.com", "squatter-pass-123");
        String squatterToken = login("victim@example.com", "squatter-pass-123");

        mockMvc.perform(get("/api/v1/auth/me").header("Authorization", squatterToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.emailVerified", is(false)));
        mockMvc.perform(get("/api/v1/customer/appointments").header("Authorization", squatterToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/customer/appointments/" + publicId + "/calendar")
                        .header("Authorization", squatterToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/v1/customer/appointments/" + publicId).header("Authorization", squatterToken))
                .andExpect(status().isForbidden());

        // Guessing the code does not help: every wrong code gets the same 400, and five use it up.
        String code =
                com.example.taskflow.testsupport.VerificationCodes.latestFor(outboxRepository, "victim@example.com");
        String wrong = code.equals("000000") ? "000001" : "000000";
        for (int attempt = 0; attempt < 5; attempt++) {
            mockMvc.perform(post("/api/v1/auth/verify-email")
                            .header("Authorization", squatterToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(objectMapper.writeValueAsString(Map.of("code", wrong))))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.message", containsString("not valid")));
        }
        mockMvc.perform(post("/api/v1/auth/verify-email")
                        .header("Authorization", squatterToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("code", code))))
                .andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/customer/appointments").header("Authorization", squatterToken))
                .andExpect(status().isForbidden());

        assertEquals(
                AppointmentStatus.PENDING,
                appointmentRepository.findByPublicId(publicId).getStatusEnum(),
                "the guest's booking must be untouched");
    }

    /** The owner of a squatted address can still register it, and the squatter is out for good. */
    @Test
    void theRealOwnerTakesOverASquattedAddress() throws Exception {
        String publicId = guestBooking("victim@example.com", "10:00");
        register("victim@example.com", "squatter-pass-123");
        String squatterToken = login("victim@example.com", "squatter-pass-123");

        register("victim@example.com", "victim-pass-123");
        String victimToken = login("victim@example.com", "victim-pass-123");
        verifyEmail(victimToken, "victim@example.com");

        mockMvc.perform(get("/api/v1/customer/appointments").header("Authorization", victimToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content[0].publicId", is(publicId)));
        mockMvc.perform(get("/api/v1/customer/appointments").header("Authorization", squatterToken))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("username", "victim@example.com", "password", "squatter-pass-123"))))
                .andExpect(status().isUnauthorized());

        // Now that the address is proven, registering it again changes nothing.
        register("victim@example.com", "squatter-pass-123");
        login("victim@example.com", "victim-pass-123");
    }

    @Test
    void registeredOwner_seesGuestBookingMadeWithItsEmail_caseInsensitively() throws Exception {
        String publicId = guestBooking("Victim@Example.com", "10:00");
        register("victim@example.com", "victim-pass-123");
        String victimToken = login("victim@example.com", "victim-pass-123");
        verifyEmail(victimToken, "victim@example.com");

        mockMvc.perform(get("/api/v1/auth/me").header("Authorization", victimToken))
                .andExpect(jsonPath("$.emailVerified", is(true)));

        mockMvc.perform(get("/api/v1/customer/appointments").header("Authorization", victimToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content", hasSize(1)))
                .andExpect(jsonPath("$.content[0].publicId", is(publicId)));
    }

    @Test
    void otherCustomer_cannotSeeOrCancelVictimsBooking() throws Exception {
        String publicId = guestBooking("victim@example.com", "10:00");
        register("victim@example.com", "victim-pass-123");
        register("bob@example.com", "bob-pass-12345");
        String bobToken = login("bob@example.com", "bob-pass-12345");
        verifyEmail(bobToken, "bob@example.com");

        mockMvc.perform(get("/api/v1/customer/appointments").header("Authorization", bobToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content", hasSize(0)))
                .andExpect(jsonPath("$.page.totalElements", is(0)));

        mockMvc.perform(delete("/api/v1/customer/appointments/" + publicId).header("Authorization", bobToken))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.message", containsString("not found or unauthorized")));

        org.junit.jupiter.api.Assertions.assertEquals(
                "PENDING",
                appointmentRepository.findByPublicId(publicId).getStatus(),
                "a failed cross-customer cancel must not cancel the booking");
    }

    /**
     * A taken address gets the same 201 as a new one (registration must not tell who is a
     * customer), the account keeps its owner's password, and the owner gets one notice however
     * often the address is tried.
     */
    @Test
    void duplicateRegistration_answersLikeANewOneAndNotifiesTheOwnerOnce() throws Exception {
        register("victim@example.com", "victim-pass-123");
        verifyEmail(login("victim@example.com", "victim-pass-123"), "victim@example.com");

        Map<String, Object> request = new HashMap<>();
        request.put("fullName", "Imposter");
        request.put("email", "Victim@Example.com");
        request.put("password", "imposter-pass-123");
        request.put("phone", "555-0333");
        for (int attempt = 0; attempt < 2; attempt++) {
            mockMvc.perform(post("/api/v1/auth/register")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(objectMapper.writeValueAsString(request)))
                    .andExpect(status().isCreated())
                    .andExpect(jsonPath("$.message", containsString("Registration received")));
        }

        login("victim@example.com", "victim-pass-123");
        mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("username", "victim@example.com", "password", "imposter-pass-123"))))
                .andExpect(status().isUnauthorized());
        Integer notices = jdbc.queryForObject(
                "SELECT COUNT(*) FROM notification_outbox WHERE recipient = ? AND message LIKE 'Subject: Your account - %'",
                Integer.class, "victim@example.com");
        assertEquals(1, notices, "one notice per address per day, however often it is tried");
    }

    @Test
    void invalidPaginationAndOverflowingOffsetsReturn400InsteadOf500() throws Exception {
        register("pager@example.com", "pager-pass-123");
        String customerToken = login("pager@example.com", "pager-pass-123");
        verifyEmail(customerToken, "pager@example.com");

        for (String query : java.util.List.of("?page=-1&size=10", "?page=0&size=0", "?page=21474837&size=100")) {
            mockMvc.perform(get("/api/v1/customer/appointments" + query).header("Authorization", customerToken))
                    .andExpect(status().isBadRequest());
            mockMvc.perform(get("/api/v1/appointments" + query)
                            .with(org.springframework.security.test.web.servlet.request
                                    .SecurityMockMvcRequestPostProcessors.user("admin")
                                    .roles("ADMIN")))
                    .andExpect(status().isBadRequest());
        }
    }
}
