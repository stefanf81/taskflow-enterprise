package com.example.taskflow.core.telemetry;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.example.taskflow.core.telemetry.ClientTelemetryEvent.Name;
import com.example.taskflow.core.telemetry.ClientTelemetryEvent.Platform;
import com.example.taskflow.core.telemetry.ClientTelemetryEvent.Route;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** Anyone can post these, so a value outside its range must not reach the metrics. */
class ClientTelemetryEventTest {

    @ParameterizedTest
    @CsvSource({"LCP,0", "LCP,600000", "CLS,10", "JS_ERROR,0"})
    void acceptsValuesInRange(Name name, double value) {
        assertDoesNotThrow(() -> new ClientTelemetryEvent(Platform.WEB, Route.LANDING, name, value));
    }

    @ParameterizedTest
    @CsvSource({"LCP,-1", "LCP,600001", "CLS,10.1", "JS_ERROR,1", "LCP,NaN", "LCP,Infinity"})
    void refusesValuesOutOfRange(Name name, double value) {
        assertThrows(
                IllegalArgumentException.class,
                () -> new ClientTelemetryEvent(Platform.WEB, Route.LANDING, name, value));
    }
}
