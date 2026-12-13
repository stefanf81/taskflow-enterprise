package com.example.taskflow.appointment;

import com.example.taskflow.appointment.internal.Appointment;
import com.example.taskflow.appointment.internal.AppointmentRepository;
import com.example.taskflow.appointment.internal.BarberRepository;
import com.example.taskflow.appointment.internal.BarberScheduleRepository;
import com.example.taskflow.appointment.internal.BarberTimeOffRepository;
import com.example.taskflow.appointment.stream.AppointmentAdminEvent;
import com.example.taskflow.core.ConflictException;
import com.example.taskflow.core.ResourceNotFoundException;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cache.annotation.Cacheable;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class BarberServiceImpl implements BarberService {

    private static final Logger logger = LoggerFactory.getLogger(BarberServiceImpl.class);

    private final BarberRepository barberRepository;
    private final BarberScheduleRepository scheduleRepository;
    private final BarberTimeOffRepository timeOffRepository;
    private final AppointmentRepository appointmentRepository;
    private final ApplicationEventPublisher eventPublisher;
    private final Clock clock;
    private final BookingProperties bookingProperties;

    public BarberServiceImpl(
            BarberRepository barberRepository,
            BarberScheduleRepository scheduleRepository,
            BarberTimeOffRepository timeOffRepository,
            AppointmentRepository appointmentRepository,
            ApplicationEventPublisher eventPublisher,
            Clock clock,
            BookingProperties bookingProperties) {
        this.barberRepository = barberRepository;
        this.scheduleRepository = scheduleRepository;
        this.timeOffRepository = timeOffRepository;
        this.appointmentRepository = appointmentRepository;
        this.eventPublisher = eventPublisher;
        this.clock = clock;
        this.bookingProperties = bookingProperties;
    }

    @Override
    @Transactional(readOnly = true)
    @Cacheable(value = "publicBarbers", sync = true)
    public List<PublicBarberResponse> getPublicBarbers() {
        return barberRepository.findAllPublicProjectedBy();
    }

    @Override
    @Transactional(readOnly = true)
    @Cacheable(value = "barbers", sync = true)
    public List<BarberResponse> getAllBarbers() {
        return barberRepository.findAllProjectedBy();
    }

    @Override
    @Transactional(readOnly = true)
    @Cacheable(value = AppointmentCacheConfig.OPENING_HOURS_CACHE, sync = true)
    public List<OpeningHoursResponse> getOpeningHours() {
        DateTimeFormatter hhmm = DateTimeFormatter.ofPattern("HH:mm");
        return scheduleRepository.findWeekdayHours().stream()
                .map(day -> new OpeningHoursResponse(
                        day.getDayOfWeek(),
                        day.getOpens().format(hhmm),
                        day.getCloses().format(hhmm)))
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public SchedulePreviewResponse previewTimeOff(Long barberId, BarberTimeOffRequest request) {
        Barber barber = barberRepository
                .findById(barberId)
                .orElseThrow(() -> new ResourceNotFoundException("Barber not found with id: " + barberId));
        List<Appointment> conflicts = timeOffConflicts(barber, request);
        return new SchedulePreviewResponse(conflicts.size(), timeOffRevision(barberId, request, conflicts));
    }

    @Override
    @Transactional
    // A new barber brings a schedule, so the shop's opening hours may change with it.
    public BarberResponse createBarber(BarberRequest request) {
        // The booking flow treats this exact name as "any barber" and never stores it, so a real
        // barber carrying it could be neither booked by name nor approved.
        if (AppointmentBookingService.NO_PREFERENCE_BARBER.equalsIgnoreCase(
                request.name().trim())) {
            throw new IllegalArgumentException("'" + AppointmentBookingService.NO_PREFERENCE_BARBER
                    + "' is reserved and cannot be used as a barber name.");
        }
        Barber saved = barberRepository.save(request.toEntity());
        // A barber without schedule rows is "not scheduled" on every day and could never be
        // booked. Give the new barber the default shift (app.booking.default-*), which
        // matches the seeded barbers (Mon-Sat 09:00-17:00); the admin can adjust it later.
        List<BarberSchedule> schedules = new ArrayList<>();
        for (Integer dayOfWeek : bookingProperties.defaultWorkingDays()) {
            BarberSchedule schedule = new BarberSchedule();
            schedule.setBarber(saved);
            schedule.setDayOfWeek(dayOfWeek);
            schedule.setStartTime(bookingProperties.shiftStart());
            schedule.setEndTime(bookingProperties.shiftEnd());
            schedules.add(schedule);
        }
        scheduleRepository.saveAll(schedules);
        eventPublisher.publishEvent(new BarberRosterChangedEvent());
        // A new barber can serve every date, so the "First Available" aggregate
        // is stale for every date. Invalidate the whole availability cache
        // (after commit, via the listener) rather than enumerating dates.
        eventPublisher.publishEvent(AvailabilityChangedEvent.allBarbers());
        return BarberResponse.fromEntity(saved);
    }

    @Override
    @Transactional(readOnly = true)
    public List<BarberTimeOffResponse> getTimeOff(Long barberId) {
        if (!barberRepository.existsById(barberId)) {
            throw new ResourceNotFoundException("Barber not found with id: " + barberId);
        }
        return timeOffRepository.findByBarberId(barberId).stream()
                .map(BarberTimeOffResponse::fromEntity)
                .toList();
    }

    @Override
    @Transactional
    public BarberTimeOffResponse addTimeOff(Long barberId, BarberTimeOffRequest request) {
        Barber barber = barberRepository
                .findByIdForUpdate(barberId)
                .orElseThrow(() -> new ResourceNotFoundException("Barber not found with id: " + barberId));
        // The same lock excludes new bookings, reschedules and approvals while we check and save.
        List<Appointment> conflicts = timeOffConflicts(barber, request);
        String expected = request.expectedConflicts();
        if (expected == null ? !conflicts.isEmpty() : !expected.equals(timeOffRevision(barberId, request, conflicts))) {
            throw new ConflictException(
                    "Review the affected bookings again and confirm any cancellations before saving time off.");
        }
        BarberTimeOff saved = timeOffRepository.save(request.toEntity(barber));

        // Invalidate the busy-slots cache for every affected date after commit so
        // a freshly-added time-off immediately blocks bookings instead of waiting
        // up to 2 minutes for the cached entry to expire. The listener evicts both
        // the concrete barber key and the "First Available" aggregate.
        eventPublisher.publishEvent(
                AvailabilityChangedEvent.range(barber.getName(), request.startDate(), request.endDate()));
        if (!conflicts.isEmpty()) {
            eventPublisher.publishEvent(new AppointmentStatsChangedEvent());
        }

        cancelBookingsDuringTimeOff(conflicts);
        logger.info(
                "Time off for barber id {} from {} to {} cancelled {} booking(s).",
                barber.getId(),
                request.startDate(),
                request.endDate(),
                conflicts.size());
        return BarberTimeOffResponse.fromEntity(saved);
    }

    private List<Appointment> timeOffConflicts(Barber barber, BarberTimeOffRequest request) {
        if (!request.isDateRangeValid()) {
            throw new IllegalArgumentException("End date must not be before start date.");
        }
        LocalDateTime now = LocalDateTime.now(clock);
        LocalDate from = request.startDate().isBefore(now.toLocalDate()) ? now.toLocalDate() : request.startDate();
        if (request.endDate().isBefore(from)) {
            return List.of();
        }
        return appointmentRepository.findActiveForBarberInRange(barber.getName(), from, request.endDate()).stream()
                .filter(appointment -> LocalDateTime.of(
                                appointment.getBookingDate(), LocalTime.parse(appointment.getBookingTime()))
                        .isAfter(now))
                .toList();
    }

    private static String timeOffRevision(Long barberId, BarberTimeOffRequest request, List<Appointment> conflicts) {
        String scope = "time-off:" + barberId + ":" + request.startDate() + ":" + request.endDate() + ";";
        return BookingRevisions.conflicts(scope, conflicts);
    }

    private void cancelBookingsDuringTimeOff(List<Appointment> conflicts) {
        if (conflicts.isEmpty()) {
            return;
        }
        for (Appointment appointment : conflicts) {
            appointment.setStatus(AppointmentStatus.CANCELLED);
        }
        // These rows are managed. Flush their updates together before notifying the outbox and review listeners.
        appointmentRepository.flush();
        for (Appointment appointment : conflicts) {
            eventPublisher.publishEvent(new AppointmentCancelledEvent(
                    AppointmentDetails.of(appointment), AppointmentCancelledEvent.CancelledBy.BARBER_UNAVAILABLE));
            eventPublisher.publishEvent(new AppointmentAdminEvent(
                    AppointmentAdminEvent.Type.UPDATED, appointment.getId(), Instant.now(clock)));
        }
    }
}
