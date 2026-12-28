import type { InferSelectModel } from 'drizzle-orm';
import type { serviceAppointments } from '@/database/schema';
import {
  adviseeOptions,
  adviseeRefundShare,
  isAdvisorLate,
  latestRescheduleStart,
  rescheduleRefusal,
} from './booking-policy';
import { BOOKING_MESSAGES } from './bookings.constants';

type Appointment = InferSelectModel<typeof serviceAppointments>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const start = new Date('2026-09-20T03:00:00.000Z');
/** A moment counted from the booking's start; negative is before it. */
const fromStart = (ms: number) => new Date(start.getTime() + ms);

function booking(overrides: Partial<Appointment> = {}): Appointment {
  return {
    state: 'BOOKED',
    type: 'CONSULTATION',
    startTime: start,
    rescheduledOnce: false,
    originalStartTime: null,
    ...overrides,
  } as Appointment;
}

describe('rescheduling rules', () => {
  it('allows a move with exactly 12 hours left, and refuses one minute later', () => {
    expect(rescheduleRefusal(booking(), fromStart(-12 * HOUR))).toBeNull();
    expect(rescheduleRefusal(booking(), fromStart(-12 * HOUR + MINUTE))).toBe(
      BOOKING_MESSAGES.rescheduleTooLate,
    );
  });

  it('allows one move only', () => {
    expect(
      rescheduleRefusal(
        booking({ rescheduledOnce: true }),
        fromStart(-48 * HOUR),
      ),
    ).toBe(BOOKING_MESSAGES.alreadyRescheduled);
  });

  it('counts the 30 days from the date first booked', () => {
    expect(latestRescheduleStart(booking())).toEqual(fromStart(30 * 24 * HOUR));
    expect(
      latestRescheduleStart(
        booking({ originalStartTime: fromStart(-10 * 24 * HOUR) }),
      ),
    ).toEqual(fromStart(20 * 24 * HOUR));
  });

  it('waives the once-only and notice rules when the Advisor is over 15 minutes late', () => {
    const moved = booking({ rescheduledOnce: true });
    expect(isAdvisorLate(moved, fromStart(15 * MINUTE))).toBe(false);
    expect(rescheduleRefusal(moved, fromStart(15 * MINUTE))).not.toBeNull();
    expect(isAdvisorLate(moved, fromStart(16 * MINUTE))).toBe(true);
    expect(rescheduleRefusal(moved, fromStart(16 * MINUTE))).toBeNull();
  });

  it.each(['PENDING_PAYMENT', 'IN_PROGRESS', 'NO_SHOW'] as const)(
    'does not call the Advisor late on a %s booking',
    (state) => {
      expect(isAdvisorLate(booking({ state }), fromStart(HOUR))).toBe(false);
    },
  );
});

describe('the refund share of an Advisee cancellation', () => {
  it.each([
    ['48 hours ahead', -48 * HOUR, 1],
    ['exactly 24 hours ahead', -24 * HOUR, 1],
    ['just under 24 hours ahead', -24 * HOUR + MINUTE, 0.5],
    ['at the start', 0, 0.5],
    ['just after the start', MINUTE, 0],
    ['15 minutes after the start', 15 * MINUTE, 0],
    ['with the Advisor over 15 minutes late', 16 * MINUTE, 1],
  ])('is right %s', (_when, offset, share) => {
    expect(adviseeRefundShare(start, fromStart(offset))).toBe(share);
  });
});

describe('what the Advisee may still do', () => {
  it('offers a move and the full fee well ahead', () => {
    expect(adviseeOptions(booking(), fromStart(-48 * HOUR))).toEqual({
      canReschedule: true,
      rescheduleRefusal: null,
      latestRescheduleStart: fromStart(30 * 24 * HOUR),
      canCancel: true,
      refundShare: 1,
    });
  });

  it('says why a move is refused', () => {
    expect(adviseeOptions(booking(), fromStart(-HOUR))).toMatchObject({
      canReschedule: false,
      rescheduleRefusal: BOOKING_MESSAGES.rescheduleTooLate,
      latestRescheduleStart: null,
      refundShare: 0.5,
    });
  });

  it.each([booking({ state: 'PENDING_PAYMENT' }), booking({ type: 'TRIAL' })])(
    'has no refund share when nothing was paid',
    (unpaid) => {
      expect(
        adviseeOptions(unpaid, fromStart(-48 * HOUR)).refundShare,
      ).toBeNull();
    },
  );

  it.each(['CANCELLED', 'COMPLETED', 'IN_PROGRESS', 'NO_SHOW'] as const)(
    'offers nothing on a %s booking',
    (state) => {
      expect(
        adviseeOptions(booking({ state }), fromStart(-48 * HOUR)),
      ).toMatchObject({
        canReschedule: false,
        rescheduleRefusal: BOOKING_MESSAGES.notReschedulable,
        canCancel: false,
        refundShare: null,
      });
    },
  );
});
