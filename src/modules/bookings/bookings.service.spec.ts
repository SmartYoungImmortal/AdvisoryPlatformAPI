import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { InferSelectModel } from 'drizzle-orm';
import type {
  advisorGlobalAvailability,
  serviceAppointments,
  services,
} from '@/database/schema';
import type { SeaweedFsStorageService } from '@/common/storage/seaweedfs-storage.service';
import type { SessionUser } from '@/modules/auth/auth.config';
import type { AvailabilityService } from '@/modules/availability/availability.service';
import type { NotificationsService } from '@/modules/notifications/notifications.service';
import type { BookingsRepository } from './bookings.repository';
import { BOOKING_MESSAGES } from './bookings.constants';
import { BookingsService } from './bookings.service';
import { OffsetPaginationDto } from '@/common/pagination/offset-pagination.dto';

type Appointment = InferSelectModel<typeof serviceAppointments>;
type AdvisorService = InferSelectModel<typeof services>;
type GlobalAvailability = InferSelectModel<typeof advisorGlobalAvailability>;

const advisee = { id: '11111111-1111-1111-1111-111111111111' } as SessionUser;
const advisor = { id: '22222222-2222-2222-2222-222222222222' } as SessionUser;
const serviceId = '33333333-3333-3333-3333-333333333333';
const bookingId = '44444444-4444-4444-4444-444444444444';
const startTime = new Date('2026-09-20T03:00:00.000Z');
const endTime = new Date('2026-09-20T04:00:00.000Z');

function makeAppointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: bookingId,
    serviceId,
    packageId: null,
    advisorId: advisor.id,
    adviseeId: advisee.id,
    type: 'CONSULTATION',
    startTime,
    endTime,
    unavailableUntil: endTime,
    blocksAvailability: true,
    cancelledByUserId: null,
    cancelledAt: null,
    chatRoomId: null,
    jitsiRoomName: null,
    rescheduledOnce: false,
    originalStartTime: null,
    state: 'PENDING_PAYMENT',
    createdAt: new Date('2026-09-12T00:00:00.000Z'),
    modifiedAt: new Date('2026-09-12T00:00:00.000Z'),
    ...overrides,
  };
}

function makeGlobal(
  overrides: Partial<GlobalAvailability> = {},
): GlobalAvailability {
  return {
    advisorId: advisor.id,
    slotIntervalMinutes: 30,
    bufferMinutes: 0,
    bookingHorizonDays: 60,
    minimumBookingNoticeMinutes: 0,
    dailyConsultationLimitMinutes: null,
    createdAt: new Date('2026-09-12T00:00:00.000Z'),
    modifiedAt: new Date('2026-09-12T00:00:00.000Z'),
    ...overrides,
  };
}

describe('BookingsService', () => {
  let service: BookingsService;
  let notifications: jest.Mocked<Pick<NotificationsService, 'notify'>>;
  let storage: jest.Mocked<Pick<SeaweedFsStorageService, 'createDownloadUrl'>>;
  let repository: jest.Mocked<
    Pick<
      BookingsRepository,
      | 'findPublishedService'
      | 'createWithSchedulingLock'
      | 'rescheduleWithSchedulingLock'
      | 'transition'
      | 'findById'
      | 'findForParticipant'
      | 'findForAdvisee'
      | 'findForAdvisor'
      | 'findManyForAdvisee'
      | 'countForAdvisee'
      | 'findManyForAdvisor'
      | 'findDetailForAdvisor'
      | 'countForAdvisor'
      | 'nameMeetingRoom'
    >
  >;
  let availability: jest.Mocked<
    Pick<
      AvailabilityService,
      | 'findSlotAt'
      | 'findRescheduleSlots'
      | 'findReplacementSlotAt'
      | 'getGlobal'
    >
  >;

  beforeEach(() => {
    repository = {
      findPublishedService: jest.fn(),
      createWithSchedulingLock: jest.fn(),
      rescheduleWithSchedulingLock: jest.fn(),
      transition: jest.fn(),
      findById: jest.fn(),
      findForParticipant: jest.fn(),
      findForAdvisee: jest.fn(),
      findForAdvisor: jest.fn(),
      findManyForAdvisee: jest.fn(),
      countForAdvisee: jest.fn(),
      findManyForAdvisor: jest.fn(),
      findDetailForAdvisor: jest.fn(),
      countForAdvisor: jest.fn(),
      nameMeetingRoom: jest.fn(),
    };
    availability = {
      findSlotAt: jest.fn(),
      findRescheduleSlots: jest.fn(),
      findReplacementSlotAt: jest.fn(),
      getGlobal: jest.fn(),
    };
    availability.getGlobal.mockResolvedValue(makeGlobal());
    notifications = { notify: jest.fn().mockResolvedValue(undefined) };
    storage = {
      createDownloadUrl: jest
        .fn()
        .mockImplementation((key: string) =>
          Promise.resolve(`https://signed.test/${key}`),
        ),
    };
    service = new BookingsService(
      repository as unknown as BookingsRepository,
      availability as unknown as AvailabilityService,
      notifications as unknown as NotificationsService,
      storage as unknown as SeaweedFsStorageService,
    );
  });

  describe('create', () => {
    beforeEach(() => {
      repository.findPublishedService.mockResolvedValue({
        id: serviceId,
        advisorId: advisor.id,
      } as AdvisorService);
      availability.findSlotAt.mockResolvedValue({ startTime, endTime });
    });

    it('creates a PENDING_PAYMENT appointment for the derived slot', async () => {
      repository.createWithSchedulingLock.mockImplementation(
        async (_advisorId, values) => makeAppointment(await values()),
      );

      const booking = await service.create(advisee, {
        serviceId,
        startTime: startTime.toISOString(),
      });

      expect(booking.state).toBe('PENDING_PAYMENT');
      expect(booking.startTime).toEqual(startTime);
      expect(repository.createWithSchedulingLock).toHaveBeenCalledWith(
        advisor.id,
        expect.any(Function),
      );
    });

    it('books a granted free trial at once, with no package, and tells both people', async () => {
      repository.createWithSchedulingLock.mockImplementation(
        async (_advisorId, values) => makeAppointment(await values()),
      );

      const booking = await service.create(advisee, {
        serviceId,
        startTime: startTime.toISOString(),
        trial: true,
      });

      expect(availability.findSlotAt).toHaveBeenCalledWith(
        serviceId,
        startTime,
        advisee.id,
        undefined,
        true,
      );
      expect(booking).toEqual(
        expect.objectContaining({
          type: 'TRIAL',
          state: 'BOOKED',
          packageId: null,
        }),
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerId: advisee.id,
          type: 'BOOKING_CONFIRMED',
        }),
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerId: advisor.id,
          type: 'BOOKING_RECEIVED',
        }),
      );
    });

    it('leaves a paid booking to the payment to confirm', async () => {
      repository.createWithSchedulingLock.mockImplementation(
        async (_advisorId, values) => makeAppointment(await values()),
      );

      const booking = await service.create(advisee, {
        serviceId,
        startTime: startTime.toISOString(),
      });

      expect(booking.type).toBe('CONSULTATION');
      expect(availability.findSlotAt).toHaveBeenCalledWith(
        serviceId,
        startTime,
        advisee.id,
        undefined,
        false,
      );
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('reports an unpublished or missing service as not found', async () => {
      repository.findPublishedService.mockResolvedValue(undefined);

      await expect(
        service.create(advisee, {
          serviceId,
          startTime: startTime.toISOString(),
        }),
      ).rejects.toThrow(NotFoundException);
      expect(repository.createWithSchedulingLock).not.toHaveBeenCalled();
    });

    it('rejects a malformed start time before asking for a slot', async () => {
      await expect(
        service.create(advisee, { serviceId, startTime: 'not-a-date' }),
      ).rejects.toThrow(BadRequestException);
      expect(availability.findSlotAt).not.toHaveBeenCalled();
    });

    it('adds the global buffer to the range the appointment blocks', async () => {
      availability.getGlobal.mockResolvedValue(
        makeGlobal({ bufferMinutes: 15 }),
      );
      repository.createWithSchedulingLock.mockImplementation(
        async (_advisorId, values) => makeAppointment(await values()),
      );

      const booking = await service.create(advisee, {
        serviceId,
        startTime: startTime.toISOString(),
      });

      expect(booking.unavailableUntil).toEqual(
        new Date(endTime.getTime() + 15 * 60000),
      );
    });

    it('rejects an Advisor booking their own service', async () => {
      await expect(
        service.create(advisor, {
          serviceId,
          startTime: startTime.toISOString(),
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a start time that is not a derived slot', async () => {
      availability.findSlotAt.mockResolvedValue(undefined);
      repository.createWithSchedulingLock.mockImplementation(
        async (_advisorId, values) => makeAppointment(await values()),
      );

      await expect(
        service.create(advisee, {
          serviceId,
          startTime: startTime.toISOString(),
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('maps the exclusion constraint violation to a conflict', async () => {
      repository.createWithSchedulingLock.mockRejectedValue({ code: '23P01' });

      await expect(
        service.create(advisee, {
          serviceId,
          startTime: startTime.toISOString(),
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rethrows a database error that is not an exclusion violation', async () => {
      const failure = { code: '23505' };
      repository.createWithSchedulingLock.mockRejectedValue(failure);

      await expect(
        service.create(advisee, {
          serviceId,
          startTime: startTime.toISOString(),
        }),
      ).rejects.toBe(failure);
    });
  });

  describe('findOne', () => {
    it('returns an appointment the caller participates in', async () => {
      repository.findForParticipant.mockResolvedValue(makeAppointment());

      const booking = await service.findOne(advisor, bookingId);

      expect(booking.id).toBe(bookingId);
      expect(repository.findForParticipant).toHaveBeenCalledWith(
        bookingId,
        advisor.id,
      );
    });

    it('hides an appointment the caller is not part of', async () => {
      repository.findForParticipant.mockResolvedValue(undefined);

      await expect(service.findOne(advisee, bookingId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('participant lists', () => {
    it('returns the owned advisor detail with the current screening-request link', async () => {
      const appointment = {
        ...makeAppointment(),
        adviseeName: 'Advisee display',
        adviseeAvatarKey: null,
        serviceName: 'Service',
        serviceImageKey: null,
        latestScreeningRequestId: null,
      };
      repository.findDetailForAdvisor.mockResolvedValue(appointment);
      await expect(
        service.findAdvisorOne(advisor, appointment.id),
      ).resolves.toMatchObject({
        id: appointment.id,
        adviseeName: 'Advisee display',
        latestScreeningRequestId: null,
      });
      expect(repository.findDetailForAdvisor).toHaveBeenCalledWith(
        appointment.id,
        advisor.id,
      );
    });

    it('does not reveal a missing or foreign advisor booking', async () => {
      repository.findDetailForAdvisor.mockResolvedValue(undefined);
      await expect(service.findAdvisorOne(advisor, 'missing')).rejects.toThrow(
        NotFoundException,
      );
    });
    it('scopes the Advisee list to the session user', async () => {
      repository.findManyForAdvisee.mockResolvedValue([makeAppointment()]);
      repository.countForAdvisee.mockResolvedValue(1);

      const page = await service.findMine(advisee, new OffsetPaginationDto());

      expect(page.total).toBe(1);
      expect(repository.findManyForAdvisee).toHaveBeenCalledWith(
        advisee.id,
        expect.anything(),
      );
    });

    it('scopes the Advisor list to the session user', async () => {
      repository.findManyForAdvisor.mockResolvedValue([
        {
          ...makeAppointment(),
          adviseeName: 'ธนกฤต ว.',
          adviseeAvatarKey: null,
          serviceName: 'วางแผนภาษีสำหรับฟรีแลนซ์',
          serviceImageKey: null,
        },
      ]);
      repository.countForAdvisor.mockResolvedValue(1);

      const page = await service.findAdvisorMine(
        advisor,
        new OffsetPaginationDto(),
      );

      expect(page.total).toBe(1);
      expect(page.items[0]).toMatchObject({
        adviseeName: 'ธนกฤต ว.',
        serviceName: 'วางแผนภาษีสำหรับฟรีแลนซ์',
      });
      expect(repository.findManyForAdvisor).toHaveBeenCalledWith(
        advisor.id,
        expect.anything(),
      );
    });

    it('draws the Advisor list with each picture as a URL: kept when it is one, presigned when stored', async () => {
      repository.findManyForAdvisor.mockResolvedValue([
        {
          ...makeAppointment(),
          adviseeName: 'ธนกฤต ว.',
          adviseeAvatarKey: 'https://example.com/face.jpg',
          serviceName: 'วางแผนภาษีสำหรับฟรีแลนซ์',
          serviceImageKey: 'services/abc/1.jpg',
        },
      ]);
      repository.countForAdvisor.mockResolvedValue(1);

      const page = await service.findAdvisorMine(
        advisor,
        new OffsetPaginationDto(),
      );

      expect(page.items[0]).toMatchObject({
        adviseeAvatarUrl: 'https://example.com/face.jpg',
        serviceImageUrl: 'https://signed.test/services/abc/1.jpg',
      });
      expect(storage.createDownloadUrl).toHaveBeenCalledTimes(1);
    });

    it('leaves a picture out when it cannot be signed', async () => {
      storage.createDownloadUrl.mockRejectedValue(new Error('storage down'));
      repository.findManyForAdvisor.mockResolvedValue([
        {
          ...makeAppointment(),
          adviseeName: 'ธนกฤต ว.',
          adviseeAvatarKey: 'avatars/me.jpg',
          serviceName: 'วางแผนภาษีสำหรับฟรีแลนซ์',
          serviceImageKey: null,
        },
      ]);
      repository.countForAdvisor.mockResolvedValue(1);

      const page = await service.findAdvisorMine(
        advisor,
        new OffsetPaginationDto(),
      );

      expect(page.items[0]).toMatchObject({
        adviseeAvatarUrl: null,
        serviceImageUrl: null,
      });
    });
  });

  describe('cancellation', () => {
    it('reopens the range when the minimum notice still holds', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-20T00:00:00.000Z'));
      availability.getGlobal.mockResolvedValue(
        makeGlobal({ minimumBookingNoticeMinutes: 60 }),
      );
      repository.findForAdvisee.mockResolvedValue(makeAppointment());
      repository.transition.mockResolvedValue(
        makeAppointment({ state: 'CANCELLED', blocksAvailability: false }),
      );

      await service.cancelAsAdvisee(advisee, bookingId);

      expect(repository.transition).toHaveBeenCalledWith(
        bookingId,
        ['PENDING_PAYMENT', 'BOOKED'],
        expect.objectContaining({
          state: 'CANCELLED',
          cancelledByUserId: advisee.id,
          blocksAvailability: false,
        }),
      );
      jest.useRealTimers();
    });

    it('keeps the range blocked inside the minimum notice', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-20T02:45:00.000Z'));
      availability.getGlobal.mockResolvedValue(
        makeGlobal({ minimumBookingNoticeMinutes: 60 }),
      );
      repository.findForAdvisor.mockResolvedValue(makeAppointment());
      repository.transition.mockResolvedValue(
        makeAppointment({ state: 'CANCELLED' }),
      );

      await service.cancelAsAdvisor(advisor, bookingId);

      expect(repository.transition).toHaveBeenCalledWith(
        bookingId,
        ['PENDING_PAYMENT', 'BOOKED'],
        expect.objectContaining({
          cancelledByUserId: advisor.id,
          blocksAvailability: true,
        }),
      );
      jest.useRealTimers();
    });

    it('records the cancelling party rather than the Advisee', async () => {
      repository.findForAdvisor.mockResolvedValue(makeAppointment());
      repository.transition.mockResolvedValue(
        makeAppointment({
          state: 'CANCELLED',
          cancelledByUserId: advisor.id,
          cancelledAt: new Date(),
        }),
      );

      const booking = await service.cancelAsAdvisor(advisor, bookingId);

      expect(booking.cancelledByUserId).toBe(advisor.id);
    });

    it('tells the other person, not the one who cancelled', async () => {
      repository.findForAdvisor.mockResolvedValue(makeAppointment());
      repository.transition.mockResolvedValue(
        makeAppointment({ state: 'CANCELLED' }),
      );
      repository.findPublishedService.mockResolvedValue({
        id: serviceId,
        name: 'ปรึกษาการเงิน',
      } as AdvisorService);

      await service.cancelAsAdvisor(advisor, bookingId);

      expect(notifications.notify).toHaveBeenCalledTimes(1);
      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerId: advisee.id,
          type: 'BOOKING_CANCELLED',
          title: 'นัดหมายถูกยกเลิก',
          resourceId: bookingId,
        }),
      );
      expect(notifications.notify.mock.calls[0][0].content).toContain(
        'ปรึกษาการเงิน',
      );
    });

    it('still cancels when the notification cannot be created', async () => {
      repository.findForAdvisee.mockResolvedValue(makeAppointment());
      repository.transition.mockResolvedValue(
        makeAppointment({ state: 'CANCELLED' }),
      );
      notifications.notify.mockRejectedValue(new Error('push down'));

      await expect(
        service.cancelAsAdvisee(advisee, bookingId),
      ).resolves.toEqual(expect.objectContaining({ state: 'CANCELLED' }));
      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({ ownerId: advisor.id }),
      );
    });

    it('hides a booking the caller does not own', async () => {
      repository.findForAdvisee.mockResolvedValue(undefined);

      await expect(
        service.cancelAsAdvisee(advisee, bookingId),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(repository.transition).not.toHaveBeenCalled();
    });

    it('reports a conflict when the state is no longer cancellable', async () => {
      repository.findForAdvisee.mockResolvedValue(
        makeAppointment({ state: 'COMPLETED' }),
      );
      repository.transition.mockResolvedValue(undefined);

      await expect(
        service.cancelAsAdvisee(advisee, bookingId),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(notifications.notify).not.toHaveBeenCalled();
    });
  });

  describe('advisor transitions', () => {
    it('starts a booked appointment', async () => {
      repository.findForAdvisor.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );
      repository.transition.mockResolvedValue(
        makeAppointment({ state: 'IN_PROGRESS' }),
      );

      const booking = await service.start(advisor, bookingId);

      expect(booking.state).toBe('IN_PROGRESS');
      expect(repository.transition).toHaveBeenCalledWith(
        bookingId,
        ['BOOKED'],
        { state: 'IN_PROGRESS' },
      );
    });

    it('completes an in-progress appointment', async () => {
      repository.findForAdvisor.mockResolvedValue(
        makeAppointment({ state: 'IN_PROGRESS' }),
      );
      repository.transition.mockResolvedValue(
        makeAppointment({ state: 'COMPLETED' }),
      );

      const booking = await service.complete(advisor, bookingId);

      expect(booking.state).toBe('COMPLETED');
      expect(repository.transition).toHaveBeenCalledWith(
        bookingId,
        ['IN_PROGRESS'],
        { state: 'COMPLETED' },
      );
    });

    it('refuses a transition on a booking owned by another Advisor', async () => {
      repository.findForAdvisor.mockResolvedValue(undefined);

      await expect(service.start(advisor, bookingId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(repository.transition).not.toHaveBeenCalled();
    });

    it('refuses a no-show before the appointment starts', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-20T02:59:00.000Z'));
      repository.findForAdvisor.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );

      await expect(
        service.recordNoShow(advisor, bookingId),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(repository.transition).not.toHaveBeenCalled();
      jest.useRealTimers();
    });

    it('records a no-show once the appointment has started', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-20T03:01:00.000Z'));
      repository.findForAdvisor.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );
      repository.transition.mockResolvedValue(
        makeAppointment({ state: 'NO_SHOW' }),
      );

      const booking = await service.recordNoShow(advisor, bookingId);

      expect(booking.state).toBe('NO_SHOW');
      expect(repository.transition).toHaveBeenCalledWith(
        bookingId,
        ['BOOKED'],
        { state: 'NO_SHOW' },
      );
      jest.useRealTimers();
    });

    it('reports a conflict when a concurrent caller already moved the state', async () => {
      repository.findForAdvisor.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );
      repository.transition.mockResolvedValue(undefined);

      await expect(service.start(advisor, bookingId)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('reschedule', () => {
    const newStart = new Date('2026-09-21T03:00:00.000Z');
    const newEnd = new Date('2026-09-21T04:00:00.000Z');

    afterEach(() => {
      jest.useRealTimers();
    });
    beforeEach(() => {
      // Well ahead of the booking, so the notice rule is met.
      jest.useFakeTimers().setSystemTime(new Date('2026-09-12T00:00:00.000Z'));
      availability.findReplacementSlotAt.mockResolvedValue({
        startTime: newStart,
        endTime: newEnd,
      });
    });

    it('carries the paid state onto the replacement appointment', async () => {
      const original = makeAppointment({ state: 'BOOKED' });
      repository.findForAdvisee.mockResolvedValue(original);
      repository.rescheduleWithSchedulingLock.mockImplementation(
        async (_advisorId, _bookingId, _states, _cancellation, values) =>
          makeAppointment(await values(original)),
      );

      const booking = await service.reschedule(advisee, bookingId, {
        startTime: newStart.toISOString(),
      });

      expect(booking.state).toBe('BOOKED');
      expect(booking.startTime).toEqual(newStart);
      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerId: advisor.id,
          type: 'BOOKING_RESCHEDULED',
          title: 'นัดหมายถูกเลื่อน',
          resourceId: booking.id,
        }),
      );
    });

    it('leaves an unpaid appointment pending payment', async () => {
      const original = makeAppointment();
      repository.findForAdvisee.mockResolvedValue(original);
      repository.rescheduleWithSchedulingLock.mockImplementation(
        async (_advisorId, _bookingId, _states, _cancellation, values) =>
          makeAppointment(await values(original)),
      );

      const booking = await service.reschedule(advisee, bookingId, {
        startTime: newStart.toISOString(),
      });

      expect(booking.state).toBe('PENDING_PAYMENT');
    });

    it('keeps a moved free trial a free trial', async () => {
      const original = makeAppointment({ type: 'TRIAL', state: 'BOOKED' });
      repository.findForAdvisee.mockResolvedValue(original);
      repository.rescheduleWithSchedulingLock.mockImplementation(
        async (_advisorId, _bookingId, _states, _cancellation, values) =>
          makeAppointment(await values(original)),
      );

      const booking = await service.reschedule(advisee, bookingId, {
        startTime: newStart.toISOString(),
      });

      expect(booking).toEqual(
        expect.objectContaining({ type: 'TRIAL', state: 'BOOKED' }),
      );
    });

    it('hands the original chat room on to the replacement', async () => {
      const chatRoomId = '55555555-5555-4555-8555-555555555555';
      const original = makeAppointment({ chatRoomId });
      repository.findForAdvisee.mockResolvedValue(original);
      let replacementValues: Partial<Appointment> | undefined;
      repository.rescheduleWithSchedulingLock.mockImplementation(
        async (_advisorId, _bookingId, _states, _cancellation, values) => {
          replacementValues = await values(original);
          return makeAppointment(replacementValues);
        },
      );

      await service.reschedule(advisee, bookingId, {
        startTime: newStart.toISOString(),
      });

      expect(replacementValues).toEqual(
        expect.objectContaining({ chatRoomId, startTime: newStart }),
      );
    });

    it('cancels the original under the same Advisor lock', async () => {
      const original = makeAppointment();
      repository.findForAdvisee.mockResolvedValue(original);
      repository.rescheduleWithSchedulingLock.mockImplementation(
        async (_advisorId, _bookingId, _states, _cancellation, values) =>
          makeAppointment(await values(original)),
      );

      await service.reschedule(advisee, bookingId, {
        startTime: newStart.toISOString(),
      });

      expect(repository.rescheduleWithSchedulingLock).toHaveBeenCalledWith(
        advisor.id,
        bookingId,
        ['PENDING_PAYMENT', 'BOOKED'],
        expect.objectContaining({
          state: 'CANCELLED',
          cancelledByUserId: advisee.id,
        }),
        expect.any(Function),
      );
    });

    it('reports a conflict when the original is no longer cancellable', async () => {
      repository.findForAdvisee.mockResolvedValue(
        makeAppointment({ state: 'CANCELLED' }),
      );
      repository.rescheduleWithSchedulingLock.mockResolvedValue(undefined);

      await expect(
        service.reschedule(advisee, bookingId, {
          startTime: newStart.toISOString(),
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('maps a lost exclusion race on the new time to a conflict', async () => {
      repository.findForAdvisee.mockResolvedValue(makeAppointment());
      repository.rescheduleWithSchedulingLock.mockRejectedValue({
        code: '23P01',
      });

      await expect(
        service.reschedule(advisee, bookingId, {
          startTime: newStart.toISOString(),
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('hides a booking the caller does not own', async () => {
      repository.findForAdvisee.mockResolvedValue(undefined);

      await expect(
        service.reschedule(advisee, bookingId, {
          startTime: newStart.toISOString(),
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('the terms on moving a booking', () => {
    const newStart = new Date('2026-09-21T03:00:00.000Z');
    const move = (startTime = newStart) =>
      service.reschedule(advisee, bookingId, {
        startTime: startTime.toISOString(),
      });
    const range = { from: '2026-09-21', to: '2026-10-30' };
    let replacement: Partial<Appointment> | undefined;

    function given(overrides: Partial<Appointment>, now: string) {
      jest.useFakeTimers().setSystemTime(new Date(now));
      const original = makeAppointment({ state: 'BOOKED', ...overrides });
      repository.findForAdvisee.mockResolvedValue(original);
      repository.findForParticipant.mockResolvedValue(original);
      repository.rescheduleWithSchedulingLock.mockImplementation(
        async (_advisorId, _bookingId, _states, _cancellation, values) => {
          replacement = await values(original);
          return makeAppointment(replacement);
        },
      );
      availability.findReplacementSlotAt.mockResolvedValue({
        startTime: newStart,
        endTime: new Date('2026-09-21T04:00:00.000Z'),
      });
    }

    beforeEach(() => {
      replacement = undefined;
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it.each([
      [
        'it was already moved once',
        { rescheduledOnce: true },
        '2026-09-12T00:00:00.000Z',
        BOOKING_MESSAGES.alreadyRescheduled,
      ],
      [
        'it starts in under 12 hours',
        {},
        '2026-09-19T15:01:00.000Z',
        BOOKING_MESSAGES.rescheduleTooLate,
      ],
    ])(
      'refuses a move when %s, and offers no slots',
      async (_why, overrides, now, message) => {
        given(overrides, now);
        await expect(move()).rejects.toThrow(new ConflictException(message));
        await expect(
          service.findRescheduleSlots(advisee, bookingId, range),
        ).rejects.toThrow(new ConflictException(message));
        expect(repository.rescheduleWithSchedulingLock).not.toHaveBeenCalled();
      },
    );

    it('refuses a new time more than 30 days after the original date', async () => {
      given(
        { originalStartTime: new Date('2026-08-20T03:00:00.000Z') },
        '2026-09-12T00:00:00.000Z',
      );
      await expect(move()).rejects.toThrow(
        new BadRequestException(BOOKING_MESSAGES.rescheduleTooFar),
      );
      expect(repository.rescheduleWithSchedulingLock).not.toHaveBeenCalled();
    });

    it('offers only the slots inside those 30 days', async () => {
      given({}, '2026-09-12T00:00:00.000Z');
      const inside = { startTime: new Date('2026-10-20T03:00:00.000Z') };
      const outside = { startTime: new Date('2026-10-20T03:30:00.000Z') };
      availability.findRescheduleSlots.mockResolvedValue([inside, outside]);
      await expect(
        service.findRescheduleSlots(advisee, bookingId, range),
      ).resolves.toEqual([inside]);
    });

    it('marks the replacement as moved, keeping the date first booked', async () => {
      given({}, '2026-09-12T00:00:00.000Z');
      await move();
      expect(replacement).toMatchObject({
        rescheduledOnce: true,
        originalStartTime: startTime,
      });
    });

    it('lets an Advisor no-show be moved again without using up the one move', async () => {
      given({ rescheduledOnce: true }, '2026-09-20T03:16:00.000Z');
      await move();
      expect(replacement).toMatchObject({ rescheduledOnce: true });

      given({}, '2026-09-20T03:16:00.000Z');
      await move();
      expect(replacement).toMatchObject({ rescheduledOnce: false });
    });

    it('tells the Advisee their options, and the Advisor none', async () => {
      given({}, '2026-09-12T00:00:00.000Z');
      await expect(service.findOne(advisee, bookingId)).resolves.toMatchObject({
        adviseeOptions: { canReschedule: true, refundShare: 1 },
      });
      await expect(service.findOne(advisor, bookingId)).resolves.toMatchObject({
        adviseeOptions: null,
      });
    });
  });

  describe('openMeeting', () => {
    // Five minutes before the appointment: inside the ten-minute window.
    beforeEach(() => {
      jest.useFakeTimers({ now: startTime.getTime() - 5 * 60000 });
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it('names the room the first time it is opened and gives its address', async () => {
      repository.findForParticipant.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );
      repository.nameMeetingRoom.mockImplementation((_id, name) =>
        Promise.resolve(name),
      );

      const meeting = await service.openMeeting(advisee, bookingId);

      expect(repository.findForParticipant).toHaveBeenCalledWith(
        bookingId,
        advisee.id,
      );
      expect(meeting.url).toMatch(
        /^https:\/\/meet\.jit\.si\/advisory-[0-9a-f-]{36}$/,
      );
    });

    it('gives the room an appointment already has without naming another', async () => {
      repository.findForParticipant.mockResolvedValue(
        makeAppointment({ state: 'BOOKED', jitsiRoomName: 'advisory-room' }),
      );

      const meeting = await service.openMeeting(advisor, bookingId);

      expect(meeting.url).toBe('https://meet.jit.si/advisory-room');
      expect(repository.nameMeetingRoom).not.toHaveBeenCalled();
    });

    it('rejects anybody who is not a participant', async () => {
      repository.findForParticipant.mockResolvedValue(undefined);

      await expect(service.openMeeting(advisee, bookingId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('has no room for an appointment that is not paid', async () => {
      repository.findForParticipant.mockResolvedValue(makeAppointment());

      await expect(service.openMeeting(advisee, bookingId)).rejects.toThrow(
        ConflictException,
      );
    });

    it('keeps a booked room shut until ten minutes before the start', async () => {
      jest.setSystemTime(startTime.getTime() - 11 * 60000);
      repository.findForParticipant.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );

      await expect(service.openMeeting(advisee, bookingId)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('shuts a booked room once the appointment has ended', async () => {
      jest.setSystemTime(endTime.getTime() + 60000);
      repository.findForParticipant.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );

      await expect(service.openMeeting(advisee, bookingId)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('keeps a started session’s room open past its end', async () => {
      jest.setSystemTime(endTime.getTime() + 15 * 60000);
      repository.findForParticipant.mockResolvedValue(
        makeAppointment({
          state: 'IN_PROGRESS',
          jitsiRoomName: 'advisory-room',
        }),
      );

      await expect(service.openMeeting(advisee, bookingId)).resolves.toEqual({
        url: 'https://meet.jit.si/advisory-room',
      });
    });
  });

  describe('confirmPayment', () => {
    it('moves a pending appointment to BOOKED', async () => {
      repository.transition.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );

      const booking = await service.confirmPayment(bookingId);

      expect(booking.state).toBe('BOOKED');
      expect(repository.transition).toHaveBeenCalledWith(
        bookingId,
        ['PENDING_PAYMENT'],
        { state: 'BOOKED' },
      );
    });

    it('notifies the advisee and the advisor once the appointment is BOOKED', async () => {
      repository.transition.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );
      repository.findPublishedService.mockResolvedValue({
        id: serviceId,
        name: 'ปรึกษาการเงิน',
      } as AdvisorService);

      await service.confirmPayment(bookingId);

      expect(notifications.notify).toHaveBeenCalledTimes(2);
      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerId: advisee.id,
          type: 'BOOKING_CONFIRMED',
          resourceId: bookingId,
        }),
      );
      expect(notifications.notify.mock.calls[0][0].content).toContain(
        'ปรึกษาการเงิน',
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerId: advisor.id,
          type: 'BOOKING_RECEIVED',
          resourceId: bookingId,
        }),
      );
    });

    it('writes each notification in Thai and in English, with the date as each language writes it', async () => {
      repository.transition.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );
      repository.findPublishedService.mockResolvedValue({
        id: serviceId,
        name: 'ปรึกษาการเงิน',
      } as AdvisorService);

      await service.confirmPayment(bookingId);

      // 2026-09-20T03:00Z is 10:00 in Bangkok.
      const [[confirmed], [received]] = notifications.notify.mock.calls;
      expect(confirmed).toEqual(
        expect.objectContaining({
          title: 'การจองของคุณได้รับการยืนยันแล้ว',
          content: 'ปรึกษาการเงิน · 20 ก.ย. 2569 10:00',
          en: {
            title: 'Your booking is confirmed',
            content: 'ปรึกษาการเงิน · 20 Sept 2026, 10:00',
          },
        }),
      );
      expect(received).toEqual(
        expect.objectContaining({
          title: 'มีการจองใหม่',
          content: 'ปรึกษาการเงิน · 20 ก.ย. 2569 10:00',
          en: {
            title: 'You have a new booking',
            content: 'ปรึกษาการเงิน · 20 Sept 2026, 10:00',
          },
        }),
      );
    });

    it('still confirms when a notification cannot be created', async () => {
      repository.transition.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );
      repository.findPublishedService.mockResolvedValue(undefined);
      notifications.notify.mockRejectedValue(new Error('db down'));

      const booking = await service.confirmPayment(bookingId);

      expect(booking.state).toBe('BOOKED');
    });

    it('is idempotent for a redelivered webhook', async () => {
      repository.transition.mockResolvedValue(undefined);
      repository.findById.mockResolvedValue(
        makeAppointment({ state: 'BOOKED' }),
      );

      const booking = await service.confirmPayment(bookingId);

      expect(booking.state).toBe('BOOKED');
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('reports a missing appointment rather than inventing one', async () => {
      repository.transition.mockResolvedValue(undefined);
      repository.findById.mockResolvedValue(undefined);

      await expect(service.confirmPayment(bookingId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
