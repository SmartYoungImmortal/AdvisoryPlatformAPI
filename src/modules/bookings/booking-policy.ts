/**
 * Section 6 of the terms: what an Advisee may still do with a booking.
 *
 * Pure functions of the booking and a moment, so `GET /bookings/:bookingId`, the reschedule
 * routes and the refund calculation all read one set of rules.
 */
import type { InferSelectModel } from 'drizzle-orm';
import type { serviceAppointments } from '@/database/schema';
import { canTransition } from './booking-states';
import { BOOKING_MESSAGES } from './bookings.constants';

type Appointment = InferSelectModel<typeof serviceAppointments>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const BOOKING_POLICY = {
  /** A booking can be moved until this long before it starts. */
  rescheduleNoticeMs: 12 * HOUR,
  /** How far past the original date a booking can be moved. */
  rescheduleWindowMs: 30 * DAY,
  /** An Advisor who has not started the session this long after its start is a no-show. */
  advisorLateMs: 15 * MINUTE,
  /** Cancelling with at least this much notice refunds in full. */
  fullRefundNoticeMs: 24 * HOUR,
} as const;

/**
 * More than 15 minutes past the start and still only `BOOKED`: the Advisor never started it.
 * That is the one record of attendance there is.
 */
export function isAdvisorLate(appointment: Appointment, at: Date): boolean {
  return (
    appointment.state === 'BOOKED' &&
    at.getTime() - appointment.startTime.getTime() >
      BOOKING_POLICY.advisorLateMs
  );
}

/**
 * Why the Advisee may not move this booking, or null when they may. An Advisor no-show is
 * outside both the once-only rule and the notice rule.
 */
export function rescheduleRefusal(
  appointment: Appointment,
  at: Date,
): string | null {
  if (isAdvisorLate(appointment, at)) return null;
  if (appointment.rescheduledOnce) return BOOKING_MESSAGES.alreadyRescheduled;
  if (
    appointment.startTime.getTime() - at.getTime() <
    BOOKING_POLICY.rescheduleNoticeMs
  )
    return BOOKING_MESSAGES.rescheduleTooLate;
  return null;
}

/** The last moment a booking can be moved to, counted from the date it was first booked for. */
export function latestRescheduleStart(appointment: Appointment): Date {
  const original = appointment.originalStartTime ?? appointment.startTime;
  return new Date(original.getTime() + BOOKING_POLICY.rescheduleWindowMs);
}

/**
 * The share of the fee an Advisee's cancellation at `cancelledAt` gives back, for a booking the
 * Advisor had not started. The payment provider's fee is the refund calculation's business.
 *
 * 24 hours or more ahead: all. Less than that, up to the start: half. After the start: none,
 * until the Advisor is more than 15 minutes late, which gives back all.
 */
export function adviseeRefundShare(
  startTime: Date,
  cancelledAt: Date,
): 0 | 0.5 | 1 {
  const notice = startTime.getTime() - cancelledAt.getTime();
  if (notice >= BOOKING_POLICY.fullRefundNoticeMs) return 1;
  if (notice >= 0) return 0.5;
  return -notice > BOOKING_POLICY.advisorLateMs ? 1 : 0;
}

export interface AdviseeOptions {
  canReschedule: boolean;
  /** Why not, in words for the Advisee; null when they can. */
  rescheduleRefusal: string | null;
  /** The latest start a reschedule may pick; null when they cannot reschedule. */
  latestRescheduleStart: Date | null;
  canCancel: boolean;
  /** 0, 0.5 or 1 of the fee if cancelled now; null when nothing was paid or it cannot be cancelled. */
  refundShare: number | null;
}

export function adviseeOptions(
  appointment: Appointment,
  at: Date,
): AdviseeOptions {
  const canCancel = canTransition(appointment.state, 'CANCELLED');
  const refusal = canCancel
    ? rescheduleRefusal(appointment, at)
    : BOOKING_MESSAGES.notReschedulable;
  const paid =
    appointment.state === 'BOOKED' && appointment.type === 'CONSULTATION';
  return {
    canReschedule: refusal === null,
    rescheduleRefusal: refusal,
    latestRescheduleStart:
      refusal === null ? latestRescheduleStart(appointment) : null,
    canCancel,
    refundShare: paid ? adviseeRefundShare(appointment.startTime, at) : null,
  };
}
