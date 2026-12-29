package com.example.taskflow.auth;

import static org.hamcrest.Matchers.containsString;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.example.taskflow.auth.internal.UserRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.Cookie;
import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;

/**
 * HTTP-boundary authorization matrix against the real {@code SecurityFilterChain}
 * and real JWT decoding.
 *
 * <p>Deliberately does not import {@link TestSecurityConfig}: its {@code @Primary}
 * in-memory user store contains only an admin, so CUSTOMER role tests would not
 * work. Users are seeded through the real repository instead.
 *
 * <p>Filter-chain 403 responses carry no JSON body (they are produced by the
 * access-denied handler before the controller), so only status codes are asserted.
 */
@SpringBootTest(properties = {"app.rate-limit.enabled=false"})
@AutoConfigureMockMvc
class SecurityAuthorizationIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private PasswordEncoder passwordEncoder;

    private final ObjectMapper objectMapper = new ObjectMapper();

    private String adminToken;
    private String customerToken;

    @Autowired
    private org.springframework.web.context.WebApplicationContext context;

    private org.springframework.security.web.csrf.CsrfTokenRepository originalCsrfTokenRepository;

    /** {@code csrf()} replaces the filter's cookie repository for good; see OpenApiSecurityDocumentationTest. */
    @BeforeEach
    void rememberCsrfTokenRepository() {
        originalCsrfTokenRepository = org.springframework.security.test.web.support.WebTestUtils.getCsrfTokenRepository(
                new org.springframework.mock.web.MockHttpServletRequest(context.getServletContext()));
    }

    @org.junit.jupiter.api.AfterEach
    void restoreCsrfTokenRepository() {
        org.springframework.security.test.web.support.WebTestUtils.setCsrfTokenRepository(
                new org.springframework.mock.web.MockHttpServletRequest(context.getServletContext()),
                originalCsrfTokenRepository);
    }

    @BeforeEach
    void setUp() throws Exception {
        userRepository.deleteAll();

        userRepository.save(new AppUser(
                "admin@taskflow.com",
                passwordEncoder.encode("admin-password"),
                "Shop Owner",
                "555-0001",
                "ROLE_ADMIN"));
        AppUser customer = new AppUser(
                "customer@taskflow.com",
                passwordEncoder.encode("customer-password"),
                "Jane Customer",
                "555-0002",
                "ROLE_CUSTOMER");
        // The customer endpoints need a verified address (ADR-025); unverifiedCustomer* tests cover the 403.
        customer.markEmailVerified(java.time.Instant.parse("2026-01-01T00:00:00Z"));
        userRepository.save(customer);

        adminToken = "Bearer " + login("admin@taskflow.com", "admin-password");
        customerToken = "Bearer " + login("customer@taskflow.com", "customer-password");
    }

    private String login(String username, String password) throws Exception {
        Map<String, String> request = new HashMap<>();
        request.put("username", username);
        request.put("password", password);
        return mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(request)))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getCookie("access_token")
                .getValue();
    }

    // ------------------------------------------------------------------
    // Anonymous → 401
    // ------------------------------------------------------------------

    @Test
    void anonymous_shouldBeUnauthorizedOnProtectedEndpoints() throws Exception {
        mockMvc.perform(get("/api/v1/appointments")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/appointments/calendar")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/appointments/events")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/barbers/admin")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/notifications")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/customer/appointments")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/actuator/info")).andExpect(status().isUnauthorized());
    }

    @Test
    void bookingEmailResendIsPublicButProtectsCookieRequests() throws Exception {
        String path = "/api/v1/appointments/public/booking-email/resend";
        String body = "{\"email\":\"customer@taskflow.com\"}";
        mockMvc.perform(post(path).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isNoContent());
        mockMvc.perform(post(path)
                        .cookie(new Cookie("access_token", customerToken.substring("Bearer ".length())))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isForbidden());
    }

    /** The former permitAll + CSRF exemption for the (never served) H2 console are gone: deny-by-default applies. */
    @Test
    void anonymous_h2ConsolePathIsNeitherPermittedNorCsrfExempt() throws Exception {
        mockMvc.perform(get("/h2-console/")).andExpect(status().isUnauthorized());
        mockMvc.perform(head("/h2-console/")).andExpect(status().isUnauthorized());
        mockMvc.perform(post("/h2-console/login.do")).andExpect(status().isForbidden());
    }

    @Test
    void anonymousStateChanging_withValidCsrf_shouldStillBeUnauthorized() throws Exception {
        // CSRF is satisfied so the assertion isolates authorization, not CSRF.
        mockMvc.perform(post("/api/v1/barbers")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Ghost\",\"email\":\"ghost@taskflow.com\",\"phone\":\"555-0009\"}"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/v1/catalog/products")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Ghost Wax\",\"price\":9.0,\"sortOrder\":1}"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(put("/api/v1/catalog/announcement")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"message\":\"Free cuts\"}"))
                .andExpect(status().isUnauthorized());
    }

    // ------------------------------------------------------------------
    // CUSTOMER → 403 on admin endpoints
    // ------------------------------------------------------------------

    @Test
    void customer_shouldBeForbiddenOnAdminAppointmentEndpoints() throws Exception {
        mockMvc.perform(get("/api/v1/appointments").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/appointments/calendar").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/appointments/1").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(put("/api/v1/appointments/1")
                        .header("Authorization", customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"APPROVED\"}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/v1/appointments/1").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
    }

    @Test
    void customer_shouldBeForbiddenOnAdminBarberAndCatalogEndpoints() throws Exception {
        mockMvc.perform(get("/api/v1/barbers/admin").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/barbers/1/time-off").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        String timeOff = "{\"startDate\":\"2027-01-01\",\"endDate\":\"2027-01-02\"}";
        mockMvc.perform(post("/api/v1/barbers/1/time-off/preview")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(timeOff))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/v1/barbers/1/time-off/preview")
                        .header("Authorization", customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(timeOff))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/v1/barbers/1/time-off/1").with(csrf())).andExpect(status().isUnauthorized());
        mockMvc.perform(delete("/api/v1/barbers/1/time-off/1").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/barbers/1/schedule").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/v1/barbers/1/schedule/preview")
                        .header("Authorization", customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"days\":[],\"expectedRevision\":\"r\",\"cancelConflictingAppointments\":false}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(put("/api/v1/barbers/1/schedule")
                        .header("Authorization", customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"days\":[],\"expectedRevision\":\"r\",\"cancelConflictingAppointments\":false}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/v1/barbers")
                        .header("Authorization", customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Ghost\",\"email\":\"ghost@taskflow.com\",\"phone\":\"555-0009\"}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/v1/catalog")
                        .header("Authorization", customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                                "{\"name\":\"Ghost Cut\",\"price\":10.0,\"durationMinutes\":15,\"category\":\"hair\"}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/v1/catalog/1").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        // The retired list sits under the public GET /api/v1/catalog/** rule: its own rule must win.
        mockMvc.perform(get("/api/v1/catalog/retired").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/v1/catalog/1/restore").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        // Retail products: public to read, admin-only to write (the catalog's /** write rules).
        String product = "{\"name\":\"Ghost Wax\",\"price\":9.0,\"sortOrder\":1}";
        mockMvc.perform(post("/api/v1/catalog/products")
                        .header("Authorization", customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(product))
                .andExpect(status().isForbidden());
        mockMvc.perform(put("/api/v1/catalog/products/1")
                        .header("Authorization", customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(product))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/v1/catalog/products/1").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        // The landing pages' promo strip: guests read it from /public/shop, only the owner sets it.
        mockMvc.perform(put("/api/v1/catalog/announcement")
                        .header("Authorization", customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"message\":\"Free cuts\"}"))
                .andExpect(status().isForbidden());
    }

    @Test
    void customer_shouldBeForbiddenOnNotificationAndSwaggerEndpoints() throws Exception {
        mockMvc.perform(get("/api/v1/notifications").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/swagger-ui/index.html").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
    }

    // ------------------------------------------------------------------
    // ADMIN controls
    // ------------------------------------------------------------------

    @Test
    void admin_shouldAccessAdminEndpoints() throws Exception {
        mockMvc.perform(get("/api/v1/barbers/admin").header("Authorization", adminToken))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/notifications").header("Authorization", adminToken))
                .andExpect(status().isOk());
    }

    // ------------------------------------------------------------------
    // Public endpoints remain public
    // ------------------------------------------------------------------

    @Test
    void publicEndpoints_shouldRemainAccessible() throws Exception {
        mockMvc.perform(get("/api/v1/barbers")).andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/catalog")).andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/appointments/public/busy-slots")
                        // The sentinel always resolves; a concrete name that another test class
                        // deleted from a shared database would now be a 400 (unknown barber).
                        .param("barberName", "No Preference (First Available)")
                        .param("bookingDate", "2030-05-16"))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/appointments/public/shop"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.timeZone").isNotEmpty());
        mockMvc.perform(get("/actuator/prometheus")).andExpect(status().isOk());
    }

    @Test
    void customer_shouldAccessCustomerEndpoints() throws Exception {
        mockMvc.perform(get("/api/v1/customer/appointments").header("Authorization", customerToken))
                .andExpect(status().isOk());
    }

    /** Issue #215 / ADR-025: an account that has not proven its address is kept off every customer route. */
    @Test
    void unverifiedCustomer_isForbiddenOnEveryCustomerRouteButMayVerify() throws Exception {
        userRepository.save(new AppUser(
                "unverified@taskflow.com",
                passwordEncoder.encode("unverified-password"),
                "Not Yet",
                null,
                "ROLE_CUSTOMER"));
        String unverified = "Bearer " + login("unverified@taskflow.com", "unverified-password");
        String someId = "00000000-0000-0000-0000-000000000001";

        mockMvc.perform(get("/api/v1/customer/appointments").header("Authorization", unverified))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/customer/appointments").header("Authorization", unverified))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/customer/appointments/" + someId + "/calendar")
                        .header("Authorization", unverified))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/customer/appointments/" + someId + "/availability")
                        .header("Authorization", unverified)
                        .param("date", "2030-05-16"))
                .andExpect(status().isForbidden());
        mockMvc.perform(put("/api/v1/customer/appointments/" + someId + "/reschedule")
                        .header("Authorization", unverified)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"bookingDate\":\"2030-05-16\",\"bookingTime\":\"10:00\"}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/v1/customer/appointments/" + someId).header("Authorization", unverified))
                .andExpect(status().isForbidden());

        // Signed in is enough for the verification endpoints: that is how the account gets verified.
        mockMvc.perform(post("/api/v1/auth/verify-email/resend").header("Authorization", unverified))
                .andExpect(status().isAccepted());
        mockMvc.perform(post("/api/v1/auth/verify-email")
                        .header("Authorization", unverified)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"code\":\"not-it\"}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void verificationEndpoints_requireASignedInAccount() throws Exception {
        // CSRF is satisfied so the assertion isolates authorization, not CSRF.
        mockMvc.perform(post("/api/v1/auth/verify-email")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"code\":\"123456\"}"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/v1/auth/verify-email/resend").with(csrf())).andExpect(status().isUnauthorized());
    }

    // ------------------------------------------------------------------
    // HEAD must not bypass the GET-scoped admin rules
    // ------------------------------------------------------------------

    @Test
    void head_shouldNotBypassAdminRulesForCustomers() throws Exception {
        // Spring MVC serves HEAD from every @GetMapping handler. Before the HEAD
        // twins were added these fell through to "any authenticated user" and leaked
        // existence and size (Content-Length) of admin-only data.
        mockMvc.perform(head("/api/v1/appointments").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/appointments/calendar").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/appointments").param("search", "David").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/appointments/1").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/appointments/999999").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/appointments/events").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/barbers/admin").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/barbers/1/time-off").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/barbers/1/schedule").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/catalog/retired").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/notifications").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
    }

    @Test
    void head_shouldRequireAuthenticationForAnonymous() throws Exception {
        mockMvc.perform(head("/api/v1/appointments")).andExpect(status().isUnauthorized());
        mockMvc.perform(head("/api/v1/appointments/calendar")).andExpect(status().isUnauthorized());
        mockMvc.perform(head("/api/v1/barbers/admin")).andExpect(status().isUnauthorized());
        mockMvc.perform(head("/api/v1/barbers/1/schedule")).andExpect(status().isUnauthorized());
        mockMvc.perform(head("/api/v1/notifications")).andExpect(status().isUnauthorized());
        mockMvc.perform(head("/api/v1/auth/me")).andExpect(status().isUnauthorized());
        mockMvc.perform(head("/api/v1/customer/appointments")).andExpect(status().isUnauthorized());
        mockMvc.perform(head("/api/v1/customer/appointments/00000000-0000-0000-0000-000000000001/calendar"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(head("/api/v1/catalog/retired")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/catalog/retired")).andExpect(status().isUnauthorized());
    }

    @Test
    void head_shouldWorkForAdminsAndOnPublicEndpoints() throws Exception {
        mockMvc.perform(head("/api/v1/appointments/calendar")
                        .param("from", "2030-05-13")
                        .param("to", "2030-05-19")
                        .header("Authorization", adminToken))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", containsString("no-store")));
        mockMvc.perform(head("/api/v1/barbers/admin").header("Authorization", adminToken))
                .andExpect(status().isOk());
        mockMvc.perform(head("/api/v1/notifications").header("Authorization", adminToken))
                .andExpect(status().isOk());
        mockMvc.perform(head("/api/v1/auth/me").header("Authorization", customerToken))
                .andExpect(status().isOk());
        mockMvc.perform(head("/api/v1/customer/appointments").header("Authorization", customerToken))
                .andExpect(status().isOk());
        // A blank access_token cookie falls back to the Authorization bearer header instead of dropping auth.
        mockMvc.perform(get("/api/v1/auth/me")
                        .cookie(new jakarta.servlet.http.Cookie("access_token", ""))
                        .header("Authorization", customerToken))
                .andExpect(status().isOk());
        mockMvc.perform(head("/api/v1/catalog/retired").header("Authorization", adminToken))
                .andExpect(status().isOk());
        // 404 (no such appointment/service), not 401/403: caller passes authorization.
        mockMvc.perform(head("/api/v1/appointments/999999").header("Authorization", adminToken))
                .andExpect(status().isNotFound());
        mockMvc.perform(head("/api/v1/catalog/999999")).andExpect(status().isNotFound());
        mockMvc.perform(head("/api/v1/catalog")).andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/catalog/products")).andExpect(status().isOk());
        mockMvc.perform(head("/api/v1/catalog/products")).andExpect(status().isOk());
        mockMvc.perform(head("/api/v1/barbers")).andExpect(status().isOk());
        mockMvc.perform(head("/api/v1/auth/csrf")).andExpect(status().isOk());
        mockMvc.perform(head("/api/v1/appointments/public/busy-slots")
                        .param("barberName", "No Preference (First Available)")
                        .param("bookingDate", "2030-05-16"))
                .andExpect(status().isOk());
        mockMvc.perform(head("/api/v1/appointments/public/shop")).andExpect(status().isOk());
    }

    // ------------------------------------------------------------------
    // Deny by default
    // ------------------------------------------------------------------

    @Test
    void unlistedMethodsAndPaths_shouldBeDeniedEvenForAuthenticatedUsers() throws Exception {
        mockMvc.perform(get("/api/v1/does-not-exist").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/does-not-exist").header("Authorization", adminToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(patch("/api/v1/appointments/1").header("Authorization", adminToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/does-not-exist")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/reviews/public/00000000-0000-0000-0000-000000000001"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(delete("/api/v1/reviews/public/barber-ratings").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/v1/reviews/public/barber-ratings").header("Authorization", adminToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(head("/api/v1/reviews/public/barber-ratings")).andExpect(status().isOk());
    }

    /**
     * Self-service, session renewal and telemetry: the guest variants are public and
     * CSRF-exempt (an unknown booking answers 404, never 401/403), the customer variants need
     * a session, browser renewal keeps its CSRF check, and telemetry accepts anonymous posts only.
     */
    @Test
    void selfServiceRenewalAndTelemetry_haveTheirIntendedAccessRules() throws Exception {
        String unknown = "00000000-0000-0000-0000-000000000001";
        mockMvc.perform(post("/api/v1/appointments/public/calendar/" + unknown)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"jane@example.com\"}"))
                .andExpect(status().isNotFound());
        mockMvc.perform(
                        put("/api/v1/appointments/public/reschedule/" + unknown)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        "{\"email\":\"jane@example.com\",\"bookingDate\":\"2030-05-16\",\"bookingTime\":\"10:00\"}"))
                .andExpect(status().isNotFound());
        mockMvc.perform(post("/api/v1/appointments/public/reschedule/" + unknown + "/availability")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"jane@example.com\",\"bookingDate\":\"2030-05-16\"}"))
                .andExpect(status().isNotFound());

        mockMvc.perform(get("/api/v1/customer/appointments/" + unknown + "/calendar"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/customer/appointments/" + unknown + "/availability")
                        .param("bookingDate", "2030-05-16"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(head("/api/v1/customer/appointments/" + unknown + "/availability")
                        .param("bookingDate", "2030-05-16"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/customer/appointments/" + unknown + "/availability")
                        .param("bookingDate", "2030-05-16")
                        .header("Authorization", customerToken))
                .andExpect(status().isNotFound());
        mockMvc.perform(put("/api/v1/customer/appointments/" + unknown + "/reschedule")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"bookingDate\":\"2030-05-16\",\"bookingTime\":\"10:00\"}"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/customer/appointments/" + unknown + "/calendar")
                        .header("Authorization", customerToken))
                .andExpect(status().isNotFound());
        mockMvc.perform(put("/api/v1/customer/appointments/" + unknown + "/reschedule")
                        .header("Authorization", customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"bookingDate\":\"2030-05-16\",\"bookingTime\":\"10:00\"}"))
                .andExpect(status().isNotFound());

        // Renewal authenticates the refresh credential itself, so it is permitted; an unknown one is a 401.
        mockMvc.perform(post("/api/v1/auth/mobile/refresh")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refreshToken\":\"" + "x".repeat(43) + "\"}"))
                .andExpect(status().isUnauthorized());
        // The browser variant runs on an ambient cookie and keeps the double-submit check.
        mockMvc.perform(post("/api/v1/auth/refresh").cookie(new Cookie("refresh_token", "x".repeat(43))))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/v1/telemetry")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"platform\":\"WEB\",\"route\":\"LANDING\",\"name\":\"LCP\",\"value\":1200}"))
                .andExpect(status().isNoContent());
        mockMvc.perform(get("/api/v1/telemetry")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/telemetry").header("Authorization", customerToken))
                .andExpect(status().isForbidden());
    }

    @Test
    void authMe_remainsAvailableToAnyAuthenticatedUser() throws Exception {
        mockMvc.perform(get("/api/v1/auth/me").header("Authorization", customerToken))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/auth/me")).andExpect(status().isUnauthorized());
    }

    // ------------------------------------------------------------------
    // Stale access_token cookie
    // ------------------------------------------------------------------

    @Test
    void staleCookie_shouldNotLockTheUserOutOfPublicEndpointsOrLogin() throws Exception {
        Cookie stale = new Cookie("access_token", "not-a-valid-jwt");

        // Public reads work, and the response expires the dead cookie.
        mockMvc.perform(get("/api/v1/catalog").cookie(stale))
                .andExpect(status().isOk())
                .andExpect(header().string("Set-Cookie", containsString("access_token=")))
                .andExpect(header().string("Set-Cookie", containsString("Max-Age=0")));
        mockMvc.perform(get("/api/v1/barbers").cookie(stale)).andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/auth/csrf").cookie(stale)).andExpect(status().isOk());

        // Login works despite the dead cookie and issues a fresh one.
        Map<String, String> creds = new HashMap<>();
        creds.put("username", "customer@taskflow.com");
        creds.put("password", "customer-password");
        mockMvc.perform(post("/api/v1/auth/login")
                        .cookie(stale)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(creds)))
                .andExpect(status().isOk());

        // Logout works too (it is the request that clears the cookie).
        mockMvc.perform(post("/api/v1/auth/logout").cookie(stale).with(csrf())).andExpect(status().isNoContent());
    }

    @Test
    void staleCookie_stillGetsA401OnProtectedEndpoints() throws Exception {
        mockMvc.perform(get("/api/v1/customer/appointments").cookie(new Cookie("access_token", "garbage")))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/appointments").cookie(new Cookie("access_token", "garbage")))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void validCookie_isUnaffected() throws Exception {
        String rawToken = customerToken.substring("Bearer ".length());

        mockMvc.perform(get("/api/v1/customer/appointments").cookie(new Cookie("access_token", rawToken)))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/appointments").cookie(new Cookie("access_token", rawToken)))
                .andExpect(status().isForbidden());
    }

    // ------------------------------------------------------------------
    // Logout revokes the token
    // ------------------------------------------------------------------

    @Test
    void cachedPublicReads_doNotMintXsrfCookiesForGuestOrNativeClients() throws Exception {
        mockMvc.perform(get("/api/v1/catalog"))
                .andExpect(status().isOk())
                .andExpect(header().doesNotExist("Set-Cookie"));
        mockMvc.perform(get("/api/v1/catalog").header("Authorization", customerToken))
                .andExpect(status().isOk())
                .andExpect(header().doesNotExist("Set-Cookie"));
    }

    @Test
    void cookieLogout_requiresTheActualDoubleSubmitHeader() throws Exception {
        Cookie access = new Cookie("access_token", customerToken.substring("Bearer ".length()));
        var csrfResponse = mockMvc.perform(get("/api/v1/auth/csrf").cookie(access))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse();
        Cookie xsrf = csrfResponse.getCookie("XSRF-TOKEN");
        String token = objectMapper
                .readTree(csrfResponse.getContentAsString())
                .get("token")
                .asText();

        mockMvc.perform(post("/api/v1/auth/logout").cookie(access, xsrf)).andExpect(status().isForbidden());
        mockMvc.perform(post("/api/v1/auth/logout").cookie(access, xsrf).header("X-XSRF-TOKEN", "wrong-token"))
                .andExpect(status().isForbidden());
        // A failed CSRF check must not revoke the session.
        mockMvc.perform(get("/api/v1/auth/me").cookie(access)).andExpect(status().isOk());
        mockMvc.perform(post("/api/v1/auth/logout").cookie(access, xsrf).header("X-XSRF-TOKEN", token))
                .andExpect(status().isNoContent());
    }

    @Test
    void cookieAdminMutation_remainsCsrfProtectedEvenWithABearerHeader() throws Exception {
        Cookie access = new Cookie("access_token", adminToken.substring("Bearer ".length()));
        for (String authorization : new String[] {"", adminToken}) {
            mockMvc.perform(post("/api/v1/catalog")
                            .cookie(access)
                            .header("Authorization", authorization)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{}"))
                    .andExpect(status().isForbidden());
        }
        // Header-only native clients still reach validation without a CSRF token.
        mockMvc.perform(post("/api/v1/catalog")
                        .header("Authorization", adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void logout_shouldRevokeTheTokenForItsRemainingLifetime() throws Exception {
        mockMvc.perform(get("/api/v1/customer/appointments").header("Authorization", customerToken))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/v1/auth/logout").header("Authorization", customerToken))
                .andExpect(status().isNoContent());

        mockMvc.perform(get("/api/v1/customer/appointments").header("Authorization", customerToken))
                .andExpect(status().isUnauthorized());
        // Other sessions of the same user are not affected.
        String freshToken = "Bearer " + login("customer@taskflow.com", "customer-password");
        mockMvc.perform(get("/api/v1/customer/appointments").header("Authorization", freshToken))
                .andExpect(status().isOk());
    }

    @Test
    void logout_withoutASession_shouldStillSucceedAndClearTheCookie() throws Exception {
        mockMvc.perform(post("/api/v1/auth/logout").with(csrf()))
                .andExpect(status().isNoContent())
                .andExpect(header().string("Set-Cookie", containsString("Max-Age=0")));
    }

    // ------------------------------------------------------------------
    // Per-account login throttling
    // ------------------------------------------------------------------

    @Test
    void repeatedFailedLogins_shouldThrottleTheAccountButNotOthers() throws Exception {
        Map<String, String> bad = new HashMap<>();
        bad.put("username", "throttle-target@taskflow.com");
        bad.put("password", "wrong-password");
        String body = objectMapper.writeValueAsString(bad);

        for (int i = 0; i < 10; i++) {
            mockMvc.perform(post("/api/v1/auth/login")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(body))
                    .andExpect(status().isUnauthorized());
        }
        mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isTooManyRequests())
                .andExpect(header().exists("Retry-After"));

        // A different account can still sign in.
        login("customer@taskflow.com", "customer-password");
    }
}
