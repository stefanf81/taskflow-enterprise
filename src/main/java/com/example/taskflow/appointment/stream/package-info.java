/**
 * Admin Server-Sent Events: fans {@link com.example.taskflow.appointment.stream.AppointmentAdminEvent}s
 * out to the connected admin dashboards and closes streams whose token expired or was revoked.
 * A nested module of {@code appointment}: it depends on {@code core} and on auth's
 * {@code TokenRevokedEvent}, {@code SessionRevokedEvent} and {@code AccountTokensRevokedEvent} only; the parent only publishes its event and subscribes controllers
 * through {@code AppointmentEventStreamService}.
 */
@ApplicationModule(
        displayName = "Admin event stream",
        allowedDependencies = {"core", "auth"})
package com.example.taskflow.appointment.stream;

import org.springframework.modulith.ApplicationModule;
