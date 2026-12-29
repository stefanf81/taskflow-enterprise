package com.example.taskflow.appointment;

import com.example.taskflow.appointment.stream.AppointmentEventStreamService;
import com.example.taskflow.auth.AccountTokenCheck;
import com.example.taskflow.auth.SessionRevokedEvent;
import com.example.taskflow.barber.BarberService;
import com.example.taskflow.catalog.ShopAnnouncementService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.responses.ApiResponses;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@RequestMapping("/api/v1/appointments")
@Tag(name = "Barber Appointment Management System", description = "Operations for booking and approving appointments")
@Validated
class AppointmentController {

    private final AppointmentQueryService queryService;
    private final AppointmentBookingService bookingService;
    private final AppointmentLifecycleService lifecycleService;
    private final AppointmentEventStreamService eventStreamService;
    private final BarberService barberService;
    private final BookingProperties bookingProperties;
    private final BookingEmailVerification bookingEmailVerification;
    private final AccountTokenCheck accounts;
    private final ShopAnnouncementService announcements;
    private final Clock clock;

    public AppointmentController(
            AppointmentQueryService queryService,
            AppointmentBookingService bookingService,
            AppointmentLifecycleService lifecycleService,
            AppointmentEventStreamService eventStreamService,
            BarberService barberService,
            BookingProperties bookingProperties,
            ShopAnnouncementService announcements,
            Clock clock,
            BookingEmailVerification bookingEmailVerification,
            AccountTokenCheck accounts) {
        this.queryService = queryService;
        this.bookingService = bookingService;
        this.lifecycleService = lifecycleService;
        this.eventStreamService = eventStreamService;
        this.barberService = barberService;
        this.bookingProperties = bookingProperties;
        this.bookingEmailVerification = bookingEmailVerification;
        this.accounts = accounts;
        this.announcements = announcements;
        this.clock = clock;
    }

    @GetMapping
    @Operation(
            summary = "View a list of scheduled appointments",
            description = "Can be filtered by status, customer name and booking date range, with pagination.")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "200", description = "Successfully retrieved paginated appointments"),
                @ApiResponse(
                        responseCode = "400",
                        description = "Invalid filter (for example an unknown status) or pagination parameters")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<AppointmentDashboardResponse> getAllAppointments(
            @Parameter(
                            description =
                                    "Filter by status (PENDING, APPROVED, DENIED, CANCELLED, or OVERDUE for past PENDING bookings)")
                    @RequestParam(required = false)
                    String status,
            @Parameter(
                            description =
                                    "Search by customer name, e-mail or phone (contains, case-insensitive) or by exact public id")
                    @RequestParam(required = false)
                    String search,
            @Parameter(description = "Only bookings on or after this date (YYYY-MM-DD, inclusive)")
                    @RequestParam(required = false)
                    @DateTimeFormat(iso = DateTimeFormat.ISO.DATE)
                    LocalDate from,
            @Parameter(description = "Only bookings on or before this date (YYYY-MM-DD, inclusive)")
                    @RequestParam(required = false)
                    @DateTimeFormat(iso = DateTimeFormat.ISO.DATE)
                    LocalDate to,
            @Parameter(description = "Page number (0-indexed)") @RequestParam(defaultValue = "0") @Min(0) int page,
            @Parameter(description = "Page size") @RequestParam(defaultValue = "10") @Min(1) @Max(100) int size) {

        AppointmentDashboardResponse response = queryService.getAllAppointments(status, search, from, to, page, size);
        // Customer names, e-mails and phones: no-store keeps them out of the browser and
        // device HTTP caches, where they would outlive the session.
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(response);
    }

    @GetMapping("/calendar")
    @Operation(
            summary = "List bookings that hold a slot on the owner's calendar",
            description = "Returns pending and approved bookings for an inclusive range of up to seven days.")
    @ApiResponse(responseCode = "200", description = "Calendar bookings in date, time and ID order")
    @ApiResponse(responseCode = "400", description = "Missing, invalid or out-of-range calendar dates")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<List<CalendarAppointmentResponse>> getCalendarAppointments(
            @Parameter(description = "First calendar date (YYYY-MM-DD, inclusive)")
                    @RequestParam
                    @DateTimeFormat(iso = DateTimeFormat.ISO.DATE)
                    LocalDate from,
            @Parameter(description = "Last calendar date (YYYY-MM-DD, inclusive)")
                    @RequestParam
                    @DateTimeFormat(iso = DateTimeFormat.ISO.DATE)
                    LocalDate to) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(queryService.getCalendarAppointments(from, to));
    }

    @GetMapping(value = "/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    @Operation(summary = "Subscribe to administrator appointment update events")
    @PreAuthorize("hasRole('ADMIN')")
    public SseEmitter streamAppointmentEvents(Authentication authentication, HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-cache");
        response.setHeader("X-Accel-Buffering", "no");
        // The stream outlives this request: hand over the token expiry so it is closed once the
        // token expires (non-JWT principals, e.g. in tests, simply have no expiry).
        // Also hand over the token id and its session, so the stream is closed when either is revoked.
        Instant tokenExpiresAt = authentication instanceof JwtAuthenticationToken jwt
                ? jwt.getToken().getExpiresAt()
                : null;
        String tokenId = authentication instanceof JwtAuthenticationToken jwt
                ? jwt.getToken().getId()
                : null;
        String sessionId = authentication instanceof JwtAuthenticationToken jwt
                ? jwt.getToken().getClaimAsString(SessionRevokedEvent.SESSION_CLAIM)
                : null;
        return eventStreamService.subscribe(authentication.getName(), tokenExpiresAt, tokenId, sessionId);
    }

    @GetMapping("/{id}")
    @Operation(summary = "Get an appointment by its ID")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "200", description = "Successfully retrieved appointment"),
                @ApiResponse(responseCode = "404", description = "Appointment was not found")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<AppointmentResponse> getAppointmentById(
            @Parameter(description = "The database ID of the appointment") @PathVariable Long id) {

        AppointmentResponse appointment = queryService.getAppointmentById(id);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(appointment);
    }

    @GetMapping("/public/shop")
    @Operation(
            summary =
                    "Get the shop's time zone, booking window and opening hours, which decide what is bookable (Guest Access)")
    @ApiResponse(responseCode = "200", description = "Shop time zone, booking window and opening hours returned")
    public ResponseEntity<ShopInfoResponse> getShopInfo() {
        // The zone and window change only with a deployment, but the hours change whenever an admin
        // adds a barber or edits a weekly schedule, after which both clients refetch this. Revalidate
        // with the ETag (304) like the catalog; the server-side openingHours cache serves the body.
        // The owner's promo strip rides along (catalog's cached ShopAnnouncementService), so the
        // landing pages need no request of their own for it; a new message changes the ETag.
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache().cachePublic())
                .body(new ShopInfoResponse(
                        clock.getZone().getId(),
                        bookingProperties.maxAdvanceDays(),
                        barberService.getOpeningHours(),
                        announcements.current().message()));
    }

    @GetMapping("/public/busy-slots")
    @Operation(summary = "Get a list of busy time slots for a specific barber on a specific date (Guest Access)")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "200", description = "List of busy time slots returned"),
                @ApiResponse(responseCode = "400", description = "Unknown barber or invalid date"),
                @ApiResponse(
                        responseCode = "503",
                        description = "Availability temporarily cannot be computed (database busy); retry shortly")
            })
    public ResponseEntity<java.util.List<String>> getBusySlots(
            @Parameter(description = "Barber name")
                    @NotBlank(message = "Barber name is required") @Size(max = 100, message = "Barber name must not exceed 100 characters") @RequestParam
                    String barberName,
            @Parameter(description = "Booking date (YYYY-MM-DD)")
                    @NotBlank(message = "Booking date is required") @Pattern(regexp = "^\\d{4}-\\d{2}-\\d{2}$", message = "Date must be in YYYY-MM-DD format") @RequestParam
                    String bookingDate,
            @Parameter(
                            description = "Optional service name: slots where that service would overlap a later "
                                    + "booking or run past closing time are also reported as busy")
                    @Size(max = 100, message = "Service type must not exceed 100 characters") @RequestParam(required = false)
                    String serviceType) {

        java.util.List<String> busySlots = bookingService.getBusySlots(barberName, bookingDate, serviceType);
        // Revalidated on every request: a max-age let the browser or the app's HTTP cache answer
        // the refetch that follows a booking, so the slot just taken still looked free. The ETag
        // keeps an unchanged list at a 304.
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache().cachePrivate())
                .body(busySlots);
    }

    @PutMapping("/public/cancel/{publicId}")
    @Operation(summary = "Cancel an appointment securely as a guest by verifying the booking email (Guest Access)")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "204", description = "Appointment cancelled (or already cancelled)"),
                @ApiResponse(
                        responseCode = "400",
                        description = "Invalid email, declined booking, or booking already started"),
                @ApiResponse(
                        responseCode = "404",
                        description = "Booking not found or verification failed (the same answer for both)"),
                @ApiResponse(responseCode = "409", description = "Booking changed concurrently")
            })
    public ResponseEntity<Void> publicCancelAppointment(
            @Parameter(description = "The public UUID of the appointment") @PathVariable String publicId,
            @Valid @RequestBody CancelRequest request) {
        lifecycleService.publicCancelAppointment(publicId, request.email());
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/public/booking-email/resend")
    @Operation(summary = "Request another delivery of a booking email code (Guest Access)")
    @ApiResponses({
        @ApiResponse(
                responseCode = "204",
                description = "Request processed; no booking is created and mail eligibility is not disclosed"),
        @ApiResponse(responseCode = "400", description = "Invalid email")
    })
    public ResponseEntity<Void> resendBookingEmailCode(@Valid @RequestBody BookingEmailResendRequest request) {
        if (bookingProperties.requireEmailVerification()) {
            bookingEmailVerification.confirmOrSend(request.email(), null);
        }
        return ResponseEntity.noContent().build();
    }

    @PostMapping
    @Operation(summary = "Create/Book a new appointment (Guest Access)")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "201", description = "Successfully booked appointment"),
                @ApiResponse(
                        responseCode = "200",
                        description = "Idempotent replay — the Idempotency-Key already created this booking"),
                @ApiResponse(
                        responseCode = "400",
                        description =
                                "Invalid request payload, off-grid or past time, too far ahead, too many upcoming bookings, or slot unavailable"),
                @ApiResponse(
                        responseCode = "409",
                        description = "Idempotency-Key already used for a different request, or slot just taken"),
                @ApiResponse(
                        responseCode = "428",
                        description = "Booking email proof required; enter the code emailed to the booking address")
            })
    public ResponseEntity<AppointmentResponse> createAppointment(
            @RequestHeader(value = "Idempotency-Key", required = false)
                    @Size(max = 100, message = "Idempotency-Key must not exceed 100 characters") String idempotencyKey,
            @RequestHeader(value = "X-Booking-Email-Code", required = false) @Size(max = 16) String emailCode,
            @Valid @RequestBody AppointmentCreateRequest request,
            Authentication authentication) {

        if (bookingProperties.requireEmailVerification()
                && !verifiedBookingEmail(authentication, request.customerEmail())
                && !bookingEmailVerification.confirmOrSend(request.customerEmail(), emailCode)) {
            throw new BookingEmailVerificationRequiredException();
        }
        AppointmentCreationResult result = bookingService.createAppointment(request, idempotencyKey);
        HttpStatus status = result.replayed() ? HttpStatus.OK : HttpStatus.CREATED;
        return ResponseEntity.status(status).body(result.appointment());
    }

    private boolean verifiedBookingEmail(Authentication authentication, String email) {
        return authentication instanceof JwtAuthenticationToken jwt
                && BookingEmailLock.key(jwt.getName()).equals(BookingEmailLock.key(email))
                && accounts.emailVerified(jwt.getName());
    }

    @PutMapping("/{id}")
    @Operation(summary = "Approve or Deny an appointment status (Owner Admin Access)")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "200", description = "Successfully updated appointment status"),
                @ApiResponse(responseCode = "400", description = "Invalid request payload provided"),
                @ApiResponse(responseCode = "404", description = "Appointment was not found"),
                @ApiResponse(
                        responseCode = "409",
                        description =
                                "Transition not allowed, booking cannot be approved (no barber, past, slot taken), or concurrent modification")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<AppointmentResponse> updateAppointmentStatus(
            @Parameter(description = "The database ID of the appointment to update") @PathVariable Long id,
            @Valid @RequestBody AppointmentUpdateRequest request) {

        AppointmentResponse updatedAppointment = lifecycleService.updateAppointmentStatus(id, request);
        return ResponseEntity.ok(updatedAppointment);
    }

    @DeleteMapping("/{id}")
    @Operation(summary = "Cancel an appointment (soft cancel: the booking is kept with status CANCELLED)")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "204", description = "Appointment cancelled (or already cancelled)"),
                @ApiResponse(responseCode = "400", description = "A declined appointment cannot be cancelled"),
                @ApiResponse(responseCode = "404", description = "Appointment was not found"),
                @ApiResponse(responseCode = "409", description = "Booking changed concurrently")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<Void> deleteAppointment(
            @Parameter(description = "The database ID of the appointment to delete") @PathVariable Long id) {

        lifecycleService.deleteAppointment(id);
        return ResponseEntity.noContent().build();
    }
}
