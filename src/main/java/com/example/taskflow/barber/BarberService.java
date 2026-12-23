package com.example.taskflow.barber;

import java.util.List;

public interface BarberService {
    /**
     * The name the booking flow treats as "any barber" (resolved to a real barber at booking, ADR-014).
     * No barber may carry it, case-insensitively.
     */
    String NO_PREFERENCE = "No Preference (First Available)";

    List<PublicBarberResponse> getPublicBarbers();

    List<BarberResponse> getAllBarbers();

    /**
     * The shop's weekly hours, derived from the barbers' schedules (served in the appointment
     * module's {@code ShopInfoResponse}).
     */
    List<OpeningHoursResponse> getOpeningHours();

    BarberResponse createBarber(BarberRequest request);

    List<BarberTimeOffResponse> getTimeOff(Long barberId);

    SchedulePreviewResponse previewTimeOff(Long barberId, BarberTimeOffRequest request);

    BarberTimeOffResponse addTimeOff(Long barberId, BarberTimeOffRequest request);

    /** Makes the period bookable again. Bookings it cancelled stay cancelled. */
    void deleteTimeOff(Long barberId, Long timeOffId);
}
