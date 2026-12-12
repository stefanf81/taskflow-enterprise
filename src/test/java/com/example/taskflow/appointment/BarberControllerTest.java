package com.example.taskflow.appointment;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import com.example.taskflow.core.ResourceNotFoundException;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

@ExtendWith(MockitoExtension.class)
class BarberControllerTest {

    @Mock
    private BarberService barberService;

    /** Monday 2026-07-20 08:00 in the shop. */
    private static final java.time.Clock CLOCK =
            java.time.Clock.fixed(java.time.Instant.parse("2026-07-20T08:00:00Z"), java.time.ZoneOffset.UTC);

    private BarberController barberController;

    @BeforeEach
    void setUp() {
        barberController = new BarberController(barberService, CLOCK);
    }

    @Test
    void getAllBarbers_shouldReturnList() {
        PublicBarberResponse projected = new PublicBarberResponse(1L, "Alex");
        when(barberService.getPublicBarbers()).thenReturn(List.of(projected));

        ResponseEntity<List<PublicBarberResponse>> result = barberController.getAllBarbers();

        assertEquals(HttpStatus.OK, result.getStatusCode());
        assertEquals(1, result.getBody().size());
        assertEquals("Alex", result.getBody().get(0).name());
    }

    @Test
    void getAdminBarbers_shouldReturnContactDetails() {
        BarberResponse projected = new BarberResponse(1L, "Alex", "alex@test.com", "555-1234");
        when(barberService.getAllBarbers()).thenReturn(List.of(projected));

        ResponseEntity<List<BarberResponse>> result = barberController.getAdminBarbers();

        assertEquals(HttpStatus.OK, result.getStatusCode());
        assertEquals("alex@test.com", result.getBody().get(0).email());
    }

    @Test
    void createBarber_shouldPersistAndReturn() {
        BarberRequest request = new BarberRequest("Alex", "alex@test.com", "555-1234");
        BarberResponse response = new BarberResponse(1L, "Alex", "alex@test.com", "555-1234");
        when(barberService.createBarber(any(BarberRequest.class))).thenReturn(response);

        ResponseEntity<BarberResponse> result = barberController.createBarber(request);

        assertEquals(HttpStatus.CREATED, result.getStatusCode());
        assertEquals("Alex", result.getBody().name());
    }

    @Test
    void getTimeOff_shouldReturnList() {
        BarberTimeOffResponse timeOff =
                new BarberTimeOffResponse(1L, LocalDate.of(2026, 7, 22), LocalDate.of(2026, 7, 23), "Vacation");
        when(barberService.getTimeOff(1L)).thenReturn(List.of(timeOff));

        ResponseEntity<List<BarberTimeOffResponse>> result = barberController.getTimeOff(1L);

        assertEquals(HttpStatus.OK, result.getStatusCode());
        assertEquals(1, result.getBody().size());
    }

    @Test
    void addTimeOff_shouldCreateAndReturn() {
        BarberTimeOffRequest request =
                new BarberTimeOffRequest(LocalDate.of(2026, 7, 22), LocalDate.of(2026, 7, 23), "Vacation", null);
        BarberTimeOffResponse response =
                new BarberTimeOffResponse(1L, LocalDate.of(2026, 7, 22), LocalDate.of(2026, 7, 23), "Vacation");
        when(barberService.addTimeOff(eq(1L), any(BarberTimeOffRequest.class))).thenReturn(response);

        ResponseEntity<BarberTimeOffResponse> result = barberController.addTimeOff(1L, request);

        assertEquals(HttpStatus.CREATED, result.getStatusCode());
        assertNotNull(result.getBody());
    }

    @Test
    void addTimeOff_rejectsAStartDateBeforeTheShopsToday() {
        BarberTimeOffRequest request =
                new BarberTimeOffRequest(LocalDate.of(2026, 7, 19), LocalDate.of(2026, 7, 23), "Vacation", null);

        IllegalArgumentException ex =
                assertThrows(IllegalArgumentException.class, () -> barberController.addTimeOff(1L, request));

        assertEquals("Start date must be today or in the future.", ex.getMessage());
        verifyNoInteractions(barberService);
    }

    /** 22:00 on the 20th in New York is already the 21st in UTC: the shop's today is still the 20th. */
    @Test
    void addTimeOff_acceptsTheShopsTodayEvenWhenItIsAlreadyTomorrowInUtc() {
        BarberController controller = new BarberController(
                barberService,
                java.time.Clock.fixed(
                        java.time.Instant.parse("2026-07-21T02:00:00Z"), java.time.ZoneId.of("America/New_York")));
        BarberTimeOffRequest request =
                new BarberTimeOffRequest(LocalDate.of(2026, 7, 20), LocalDate.of(2026, 7, 20), "Sick", null);
        when(barberService.addTimeOff(eq(1L), any(BarberTimeOffRequest.class)))
                .thenReturn(
                        new BarberTimeOffResponse(1L, LocalDate.of(2026, 7, 20), LocalDate.of(2026, 7, 20), "Sick"));

        assertEquals(HttpStatus.CREATED, controller.addTimeOff(1L, request).getStatusCode());
    }

    @Test
    void addTimeOff_shouldThrowWhenBarberNotFound() {
        when(barberService.addTimeOff(eq(99L), any(BarberTimeOffRequest.class)))
                .thenThrow(new ResourceNotFoundException("Barber not found with id: 99"));

        BarberTimeOffRequest request =
                new BarberTimeOffRequest(LocalDate.of(2026, 7, 22), LocalDate.of(2026, 7, 23), "Vacation", null);

        assertThrows(ResourceNotFoundException.class, () -> barberController.addTimeOff(99L, request));
    }
}
