package com.example.taskflow.barber;

/** No customer data: a confirmation must match the set of bookings the owner previewed. */
public record SchedulePreviewResponse(int conflictCount, String conflictsRevision) {}
