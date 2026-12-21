package com.example.taskflow.barber;

import java.util.List;

public record BarberScheduleResponse(List<ScheduleDay> days, String revision) {}
