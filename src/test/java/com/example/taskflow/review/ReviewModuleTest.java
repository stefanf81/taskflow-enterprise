package com.example.taskflow.review;

import static org.junit.jupiter.api.Assertions.assertFalse;

import com.example.taskflow.appointment.BookingEmailResender;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.modulith.test.ApplicationModuleTest;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * Boots review with the modules it may depend on. Reviews reference their appointment by id and carry
 * its barber and a "still approved" flag (V38), so the rating query reads the review table alone;
 * bootstrapping validates that query and the listener on the appointment events.
 */
@ApplicationModuleTest(mode = ApplicationModuleTest.BootstrapMode.ALL_DEPENDENCIES)
@TestPropertySource(properties = {"app.rate-limit.enabled=false", "app.schedulers.enabled=false"})
class ReviewModuleTest {

    @MockitoBean
    private BookingEmailResender bookingEmailResender;

    @Autowired
    private ReviewService reviews;

    @Test
    void barberRatingsAreComputedFromTheReviews() {
        assertFalse(reviews.getBarberRatings().isEmpty(), "the seeded reviews are rated");
    }
}
