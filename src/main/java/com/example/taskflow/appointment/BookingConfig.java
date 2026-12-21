package com.example.taskflow.appointment;

import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Configuration;

/** Registers {@link BookingProperties} and {@link BarberProperties}. */
@Configuration
@EnableConfigurationProperties({BookingProperties.class, BarberProperties.class})
class BookingConfig {}
