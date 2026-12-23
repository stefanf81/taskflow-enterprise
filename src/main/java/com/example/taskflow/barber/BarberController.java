package com.example.taskflow.barber;

import com.example.taskflow.core.InvalidRequestException;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.responses.ApiResponses;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/barbers")
@Tag(name = "Barber Management", description = "Operations for managing barbers, schedules, and time-off")
class BarberController {

    private final BarberService barberService;
    private final Clock clock;

    public BarberController(BarberService barberService, Clock clock) {
        this.barberService = barberService;
        this.clock = clock;
    }

    @GetMapping
    @Operation(summary = "Get all barbers")
    @ApiResponse(responseCode = "200", description = "List of all barbers returned")
    public ResponseEntity<List<PublicBarberResponse>> getAllBarbers() {
        // Admins add barbers from both clients, which then refetch this list; a still-fresh
        // browser/native HTTP cache would answer that refetch. Revalidate with the ETag instead
        // (304); the server-side @Cacheable("publicBarbers") still serves the body.
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache().cachePublic())
                .body(barberService.getPublicBarbers());
    }

    @GetMapping("/admin")
    @Operation(summary = "Get all barbers with administrative contact details")
    @ApiResponse(responseCode = "200", description = "List of all barbers returned")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<List<BarberResponse>> getAdminBarbers() {
        // Admin barbers carry staff e-mails and phones: never stored by an HTTP cache
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(barberService.getAllBarbers());
    }

    @PostMapping
    @Operation(summary = "Add a new barber")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "201", description = "Barber created successfully"),
                @ApiResponse(responseCode = "400", description = "Invalid barber data"),
                @ApiResponse(responseCode = "409", description = "A barber with that name or e-mail exists")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<BarberResponse> createBarber(@Valid @RequestBody BarberRequest request) {
        return new ResponseEntity<>(barberService.createBarber(request), HttpStatus.CREATED);
    }

    @GetMapping("/{barberId}/time-off")
    @Operation(summary = "Get time-off for a barber")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "200", description = "List of time-off periods returned"),
                @ApiResponse(responseCode = "404", description = "Barber not found")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<List<BarberTimeOffResponse>> getTimeOff(
            @Parameter(description = "Barber database ID") @PathVariable Long barberId) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(barberService.getTimeOff(barberId));
    }

    @PostMapping("/{barberId}/time-off/preview")
    @Operation(summary = "Preview the upcoming bookings a time-off period would cancel")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "200", description = "Conflict count and revision"),
                @ApiResponse(responseCode = "400", description = "Invalid time-off data"),
                @ApiResponse(responseCode = "404", description = "Barber not found"),
                @ApiResponse(responseCode = "409", description = "The same time off already exists")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public SchedulePreviewResponse previewTimeOff(
            @Parameter(description = "Barber database ID") @PathVariable Long barberId,
            @Valid @RequestBody BarberTimeOffRequest request) {
        validateTimeOffStart(request);
        return barberService.previewTimeOff(barberId, request);
    }

    @PostMapping("/{barberId}/time-off")
    @Operation(
            summary = "Add time-off for a barber",
            description = "If upcoming bookings would be cancelled, first preview this barber and date range. "
                    + "After confirming the cancellations, send the preview's conflictsRevision as expectedConflicts. "
                    + "A stale revision is refused, even if the range no longer contains any bookings.")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "201", description = "Time-off period created"),
                @ApiResponse(responseCode = "400", description = "Invalid time-off data"),
                @ApiResponse(responseCode = "404", description = "Barber not found"),
                @ApiResponse(
                        responseCode = "409",
                        description =
                                "Booking cancellations not confirmed, preview changed, or the same time off exists")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<BarberTimeOffResponse> addTimeOff(
            @Parameter(description = "Barber database ID") @PathVariable Long barberId,
            @Valid @RequestBody BarberTimeOffRequest request) {
        validateTimeOffStart(request);
        return new ResponseEntity<>(barberService.addTimeOff(barberId, request), HttpStatus.CREATED);
    }

    @DeleteMapping("/{barberId}/time-off/{timeOffId}")
    @Operation(
            summary = "Remove time-off of a barber",
            description = "The dates become bookable again. Bookings the time off cancelled stay cancelled.")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "204", description = "Time-off period removed"),
                @ApiResponse(responseCode = "404", description = "Barber or time-off period not found")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<Void> deleteTimeOff(
            @Parameter(description = "Barber database ID") @PathVariable Long barberId,
            @Parameter(description = "Time-off database ID") @PathVariable Long timeOffId) {
        barberService.deleteTimeOff(barberId, timeOffId);
        return ResponseEntity.noContent().build();
    }

    private void validateTimeOffStart(BarberTimeOffRequest request) {
        // Today is the shop's today (app.shop.time-zone), not the JVM's.
        if (request.startDate().isBefore(LocalDate.now(clock))) {
            throw new InvalidRequestException("Start date must be today or in the future.");
        }
    }
}
