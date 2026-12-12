package com.example.taskflow.appointment;

import com.example.taskflow.appointment.internal.Appointment;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.stream.Collectors;

final class BookingRevisions {
    private BookingRevisions() {}

    static String conflicts(String scope, List<Appointment> appointments) {
        return hash(scope
                + appointments.stream()
                        .sorted(Comparator.comparing(Appointment::getId))
                        .map(appointment -> appointment.getId() + ":" + appointment.getVersion())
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
