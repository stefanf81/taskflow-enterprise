package com.example.taskflow.barber;

import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Configuration;

/** Registers {@link BarberProperties}. */
@Configuration
@EnableConfigurationProperties(BarberProperties.class)
class BarberConfig {}
