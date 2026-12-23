import { array, enum as zEnum, number, object, string } from "zod/mini";

/** GET /api/v1/appointments/calendar: bookings that still hold a slot. */
export const calendarAppointmentResponseSchema = object({
  id: number(),
  customerName: string(),
  customerEmail: string(),
  customerPhone: string(),
  barberName: string(),
  bookingDate: string(),
  bookingTime: string(),
  /** `HH:mm`: the end of the booked interval, from the length the service had when it was booked. */
  bookingEndTime: string(),
  serviceType: string(),
  status: zEnum(["PENDING", "APPROVED"]),
});

export const calendarAppointmentListSchema = array(calendarAppointmentResponseSchema);
