package com.example.taskflow.appointment;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.stream.Collectors;

final class BookingRevisions {
    private BookingRevisions() {}

    static String conflicts(String scope, List<BarberBookings.BookedSlot> bookings) {
        return hash(scope
                + bookings.stream()
                        .sorted(Comparator.comparing(BarberBookings.BookedSlot::id))
                        .map(booking -> booking.id() + ":" + booking.version())
                        .collect(Collectors.joining(";")));
    }

    static String hash(String value) {
        try {
            return HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
