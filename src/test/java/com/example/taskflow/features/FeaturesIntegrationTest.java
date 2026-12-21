package com.example.taskflow.features;

import static org.hamcrest.Matchers.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.auth.AppUser;
import com.example.taskflow.auth.internal.UserRepository;
import com.example.taskflow.barber.Barber;
import com.example.taskflow.barber.BarberSchedule;
import com.example.taskflow.barber.BarberTimeOff;
import com.example.taskflow.barber.internal.BarberRepository;
import com.example.taskflow.barber.internal.BarberScheduleRepository;
import com.example.taskflow.barber.internal.BarberTimeOffRepository;
import com.example.taskflow.catalog.internal.ServiceItemRepository;
import com.example.taskflow.testsupport.MutableTestClock;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties = {"app.rate-limit.enabled=false", "app.stats.cache.ttl=0"})
@AutoConfigureMockMvc
@Import(FeaturesIntegrationTest.TestClockConfig.class)
public class FeaturesIntegrationTest {

    /** The shop clock is movable so a review can be written only after the appointment has happened. */
    @TestConfiguration
    static class TestClockConfig {
        @Bean
        @Primary
        MutableTestClock testClock() {
            return new MutableTestClock(Instant.parse("2030-05-01T09:00:00Z"));
        }
    }

    @Autowired
    private com.example.taskflow.notification.internal.NotificationOutboxRepository outboxRepository;

    @Autowired
    private MutableTestClock clock;

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ServiceItemRepository serviceItemRepository;

    @Autowired
    private BarberRepository barberRepository;

    @Autowired
    private BarberScheduleRepository barberScheduleRepository;

    @Autowired
    private BarberTimeOffRepository barberTimeOffRepository;

    @Autowired
    private AppointmentRepository appointmentRepository;

    @Autowired
    private PasswordEncoder passwordEncoder;

    private ObjectMapper objectMapper = new ObjectMapper();

    private String adminToken;

    @Autowired
    private com.example.taskflow.review.internal.ReviewRepository reviewRepository;

    @BeforeEach
    void setUp() throws Exception {
        // reviews.appointment_id is ON DELETE RESTRICT (V27): delete the seeded reviews first
        reviewRepository.deleteAll();
        clock.set(Instant.parse("2030-05-01T09:00:00Z"));
        appointmentRepository.deleteAll();
        serviceItemRepository.deleteAll();
        barberTimeOffRepository.deleteAll();
        barberScheduleRepository.deleteAll();
        barberRepository.deleteAll();
        userRepository.deleteAll();

        // 1. Create default admin user
        AppUser admin = new AppUser(
                "admin@taskflow.com", passwordEncoder.encode("admin-password"), "Shop Owner", "555-1234", "ROLE_ADMIN");
        userRepository.save(admin);

        // 2. Perform admin login
        Map<String, String> loginRequest = new HashMap<>();
        loginRequest.put("username", "admin@taskflow.com");
        loginRequest.put("password", "admin-password");

        // The JWT now lives in the HttpOnly 'access_token' cookie (C2 migration);
        // it is no longer returned in the response body.
        String cookie = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(loginRequest)))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getCookie("access_token")
                .getValue();

        adminToken = "Bearer " + cookie;
    }

    @Test
    void executeFullSuiteFeaturesFlow() throws Exception {
        // --- FEATURE 1: Dynamic Service Catalog ---
        // Create a new Service as Admin
        Map<String, Object> serviceRequest = new HashMap<>();
        serviceRequest.put("name", "Luxury Beard Sculpture");
        serviceRequest.put("price", 35.00);
        serviceRequest.put("durationMinutes", 45);
        serviceRequest.put("category", "beard");
        serviceRequest.put("description", "Premium beard lining and hot towel massage.");

        mockMvc.perform(post("/api/v1/catalog")
                        .header("Authorization", adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(serviceRequest)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id", notNullValue()))
                .andExpect(jsonPath("$.name", is("Luxury Beard Sculpture")))
                .andExpect(jsonPath("$.price", is(35.00)));

        // Get Catalog Publicly
        mockMvc.perform(get("/api/v1/catalog"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(1)))
                .andExpect(jsonPath("$[0].name", is("Luxury Beard Sculpture")));

        // --- FEATURE 5: Customer Registration & Accounts ---
        // Register Customer
        Map<String, Object> registerRequest = new HashMap<>();
        registerRequest.put("fullName", "Jane Customer");
        registerRequest.put("email", "jane@example.com");
        registerRequest.put("password", "customer-pass-888");
        registerRequest.put("phone", "555-4321");

        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(registerRequest)))
                .andExpect(status().isCreated());

        // A Thursday inside the booking window (bookings must be in the future and within 90 days)
        LocalDate thursday = LocalDate.now(clock)
                .plusDays(7)
                .with(java.time.temporal.TemporalAdjusters.nextOrSame(java.time.DayOfWeek.THURSDAY));

        // Login Customer
        Map<String, String> customerLogin = new HashMap<>();
        customerLogin.put("username", "jane@example.com");
        customerLogin.put("password", "customer-pass-888");

        // The JWT now lives in the HttpOnly 'access_token' cookie (C2 migration);
        // it is no longer returned in the response body.
        String customerCookie = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(customerLogin)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.role", is("ROLE_CUSTOMER")))
                .andReturn()
                .getResponse()
                .getCookie("access_token")
                .getValue();

        String customerToken = "Bearer " + customerCookie;

        // ADR-025: the address is proven with the e-mailed code before the customer endpoints answer.
        mockMvc.perform(post("/api/v1/auth/verify-email")
                        .header("Authorization", customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "code",
                                com.example.taskflow.testsupport.VerificationCodes.latestFor(
                                        outboxRepository, "jane@example.com")))))
                .andExpect(status().isNoContent());

        // --- FEATURE 2: Barber Schedule & Time-Off Management ---
        // Create Barber
        Barber barber = new Barber("James the Stylist", "james@taskflow.com", "555-0987");
        barber = barberRepository.save(barber);

        // Create a TimeOff for the barber
        BarberTimeOff timeOff = new BarberTimeOff();
        timeOff.setBarber(barber);
        timeOff.setStartDate(thursday.plusDays(4));
        timeOff.setEndDate(thursday.plusDays(9));
        timeOff.setReason("Training");
        barberTimeOffRepository.save(timeOff);

        // Fetch time-off for barber and verify it serializes correctly
        mockMvc.perform(get("/api/v1/barbers/" + barber.getId() + "/time-off").header("Authorization", adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(1)))
                .andExpect(jsonPath("$[0].reason", is("Training")));

        // Seed working schedule for James the Stylist for Thursday (Day 4)
        BarberSchedule schedule = new BarberSchedule();
        schedule.setBarber(barber);
        schedule.setDayOfWeek(4); // Thursday
        schedule.setStartTime(LocalTime.of(9, 0));
        schedule.setEndTime(LocalTime.of(17, 0));
        barberScheduleRepository.save(schedule);

        // Verify busy slots returns empty list for new date
        mockMvc.perform(get("/api/v1/appointments/public/busy-slots")
                        .param("barberName", "James the Stylist")
                        .param("bookingDate", thursday.toString()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(0)));

        // Create Appointment as Guest
        Map<String, Object> apptRequest = new HashMap<>();
        apptRequest.put("customerName", "Jane Customer");
        apptRequest.put("customerEmail", "jane@example.com");
        apptRequest.put("customerPhone", "555-4321");
        apptRequest.put("barberName", "James the Stylist");
        apptRequest.put("bookingDate", thursday.toString());
        apptRequest.put("bookingTime", "10:00");
        apptRequest.put("serviceType", "Luxury Beard Sculpture");

        String apptJson = mockMvc.perform(post("/api/v1/appointments")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(apptRequest)))
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString();

        @SuppressWarnings("unchecked")
        Map<String, Object> apptMap = objectMapper.readValue(apptJson, Map.class);
        String publicId = apptMap.get("publicId").toString();

        // --- FEATURE 4: Client Reviews & Ratings Engine ---
        // Ensure reviews fail if appointment is still PENDING
        Map<String, Object> reviewRequest = new HashMap<>();
        reviewRequest.put("rating", 5);
        reviewRequest.put("comment", "Absolutely amazing cut!");
        reviewRequest.put("customerEmail", "jane@example.com");

        mockMvc.perform(post("/api/v1/reviews/public/" + publicId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(reviewRequest)))
                .andExpect(status().isBadRequest());

        // Ensure reviews fail if publicId is invalid
        mockMvc.perform(post("/api/v1/reviews/public/invalid-public-id")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(reviewRequest)))
                .andExpect(status().isNotFound());

        // Ensure reviews fail if the verification email does not match the booking
        Map<String, Object> wrongEmailReview = new HashMap<>();
        wrongEmailReview.put("rating", 5);
        wrongEmailReview.put("comment", "Imposter review");
        wrongEmailReview.put("customerEmail", "someone-else@example.com");
        mockMvc.perform(post("/api/v1/reviews/public/" + publicId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(wrongEmailReview)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.message", is("Appointment not found or not available for review.")));

        // Now let's approve the appointment via admin token so it can be reviewed
        mockMvc.perform(put("/api/v1/appointments/" + apptMap.get("id"))
                        .header("Authorization", adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"APPROVED\"}"))
                .andExpect(status().isOk());

        // An approved appointment still in the future (2030-05-16 10:00) cannot be reviewed yet
        mockMvc.perform(post("/api/v1/reviews/public/" + publicId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(reviewRequest)))
                .andExpect(status().isBadRequest())
                .andExpect(
                        jsonPath("$.message", is("This appointment has not taken place yet and cannot be reviewed.")));

        // ... but once it has taken place it can
        clock.set(Instant.parse("2030-05-17T09:00:00Z"));

        // Submit the review successfully the first time
        mockMvc.perform(post("/api/v1/reviews/public/" + publicId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(reviewRequest)))
                .andExpect(status().isCreated());

        // Submit a duplicate review (should fail with 400 Bad Request)
        mockMvc.perform(post("/api/v1/reviews/public/" + publicId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(reviewRequest)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message", is("Review has already been submitted for this appointment.")));

        // --- FEATURE 5: Customer Dashboard & Private Cancellation ---
        // Fetch customer appointments (returns 1 appointment for jane@example.com)
        mockMvc.perform(get("/api/v1/customer/appointments?size=1").header("Authorization", customerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content", hasSize(1)))
                .andExpect(jsonPath("$.page.number", is(0)))
                .andExpect(jsonPath("$.page.size", is(1)))
                .andExpect(jsonPath("$.page.totalElements", is(1)))
                .andExpect(jsonPath("$.page.totalPages", is(1)))
                .andExpect(jsonPath("$.totalPages").doesNotExist())
                .andExpect(jsonPath("$.pageable").doesNotExist())
                .andExpect(jsonPath("$.sort").doesNotExist())
                .andExpect(jsonPath("$.content[0].customerEmail", is("jane@example.com")));

        // Attempt unauthorized cancellation of Jane's appointment using another customer's token
        // First register and login another customer
        Map<String, Object> otherCustomer = new HashMap<>();
        otherCustomer.put("fullName", "Bob Customer");
        otherCustomer.put("email", "bob@example.com");
        otherCustomer.put("password", "bob-pass-123");
        otherCustomer.put("phone", "555-9999");

        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(otherCustomer)))
                .andExpect(status().isCreated());

        Map<String, String> bobLogin = new HashMap<>();
        bobLogin.put("username", "bob@example.com");
        bobLogin.put("password", "bob-pass-123");

        // The JWT now lives in the HttpOnly 'access_token' cookie (C2 migration);
        // it is no longer returned in the response body.
        String bobCookie = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(bobLogin)))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getCookie("access_token")
                .getValue();

        String bobToken = "Bearer " + bobCookie;
        // A verified stranger, so the 404 below is the ownership check, not the verification gate.
        mockMvc.perform(post("/api/v1/auth/verify-email")
                        .header("Authorization", bobToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "code",
                                com.example.taskflow.testsupport.VerificationCodes.latestFor(
                                        outboxRepository, "bob@example.com")))))
                .andExpect(status().isNoContent());

        // Bob tries to cancel Jane's appointment (should fail with 404 Not Found / Unauthorized)
        mockMvc.perform(delete("/api/v1/customer/appointments/" + publicId).header("Authorization", bobToken))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.message", is("Appointment not found or unauthorized.")));

        // The appointment has already taken place (the clock was moved past it for the
        // review above), so even its owner can no longer cancel it online.
        mockMvc.perform(delete("/api/v1/customer/appointments/" + publicId).header("Authorization", customerToken))
                .andExpect(status().isBadRequest());

        // Before it starts, Jane cancels her own appointment successfully (204 No Content)
        clock.set(Instant.parse("2030-05-02T09:00:00Z"));
        mockMvc.perform(delete("/api/v1/customer/appointments/" + publicId).header("Authorization", customerToken))
                .andExpect(status().isNoContent());
    }
}
