import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';
import {
  paginateQuery,
  type OffsetPaginationDto,
  type PaginatedResult,
} from '@/common/pagination/offset-pagination.dto';
import { SeaweedFsStorageService } from '@/common/storage/seaweedfs-storage.service';
import { isAbsoluteUrl } from '@/common/storage/stored-image';
import type { serviceAppointments } from '@/database/schema';
import { AvailabilityService } from '@/modules/availability/availability.service';
import type { SessionUser } from '@/modules/auth/auth.config';
import { NotificationsService } from '@/modules/notifications/notifications.service';
import {
  adviseeOptions,
  isAdvisorLate,
  latestRescheduleStart,
  rescheduleRefusal,
} from './booking-policy';
import {
  ALLOWED_SOURCE_STATES,
  canTransition,
  reopensAvailability,
  type TransitionTarget,
} from './booking-states';
import {
  BOOKING_MESSAGES,
  BOOKING_NOTIFICATION_TITLES,
  invalidTransitionMessage,
  MEETING,
} from './bookings.constants';
import {
  type AdvisorAppointment,
  BookingsRepository,
} from './bookings.repository';
import {
  type AdvisorBookingPictures,
  AdvisorBookingResponseDto,
} from './dtos/advisor-booking-response.dto';
import { AdvisorBookingDetailResponseDto } from './dtos/advisor-booking-detail-response.dto';
import { BookingDetailResponseDto } from './dtos/booking-detail-response.dto';
import { BookingResponseDto } from './dtos/booking-response.dto';
import { CreateBookingDto } from './dtos/create-booking.dto';
import { MeetingResponseDto } from './dtos/meeting-response.dto';
import type {
  AvailabilitySlotResponseDto,
  SlotRangeQueryDto,
} from '@/modules/availability/dtos/availability.dto';
import { RescheduleBookingDto } from './dtos/reschedule-booking.dto';

type Appointment = InferSelectModel<typeof serviceAppointments>;
type NewAppointment = InferInsertModel<typeof serviceAppointments>;

/** How long a presigned avatar or service photograph on the Advisor's desk stays readable. */
const BOOKING_PICTURE_URL_EXPIRY_SECONDS = 60 * 60;
type AppointmentUpdate = Parameters<BookingsRepository['transition']>[2];

type SchedulingRequest =
  | {
      readonly kind: 'new';
      readonly serviceId: string;
      readonly advisorId: string;
      readonly adviseeId: string;
      readonly startTime: Date;
      readonly packageId?: string | null;
      readonly trial: boolean;
    }
  | {
      readonly kind: 'replacement';
      readonly original: Appointment;
      readonly startTime: Date;
      readonly releaseOriginal: boolean;
    };

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly repository: BookingsRepository,
    private readonly availability: AvailabilityService,
    private readonly notifications: NotificationsService,
    private readonly storage: SeaweedFsStorageService,
  ) {}

  async create(
    user: SessionUser,
    dto: CreateBookingDto,
  ): Promise<BookingResponseDto> {
    const service = await this.repository.findPublishedService(dto.serviceId);
    if (!service) throw new NotFoundException(BOOKING_MESSAGES.notFound);
    if (service.advisorId === user.id)
      throw new BadRequestException(BOOKING_MESSAGES.selfBooking);
    const startTime = this.parseStartTime(dto.startTime);
    const appointment = await this.claimSlot(() =>
      this.repository.createWithSchedulingLock(service.advisorId, () =>
        this.scheduledValues({
          kind: 'new',
          serviceId: service.id,
          advisorId: service.advisorId,
          adviseeId: user.id,
          startTime,
          packageId: dto.packageId,
          trial: dto.trial === true,
        }),
      ),
    );
    // A free trial has nothing to pay, so it is confirmed now rather than by the payment.
    if (appointment.type === 'TRIAL') await this.notifyConfirmed(appointment);
    return new BookingResponseDto(appointment);
  }

  async findOne(
    user: SessionUser,
    bookingId: string,
  ): Promise<BookingDetailResponseDto> {
    const appointment = await this.repository.findForParticipant(
      bookingId,
      user.id,
    );
    if (!appointment) throw new NotFoundException(BOOKING_MESSAGES.notFound);
    return new BookingDetailResponseDto(
      appointment,
      appointment.adviseeId === user.id
        ? adviseeOptions(appointment, new Date())
        : null,
    );
  }

  /**
   * The session's video room, for either participant. A booked appointment's room opens
   * `MEETING.opensMinutesBefore` its start and closes at its end; one the Advisor has started
   * stays open, so a dropped call can be rejoined when the session runs over. The room is named
   * the first time it is opened, which also gives appointments booked before rooms existed one.
   */
  async openMeeting(
    user: SessionUser,
    bookingId: string,
  ): Promise<MeetingResponseDto> {
    const appointment = await this.repository.findForParticipant(
      bookingId,
      user.id,
    );
    if (!appointment) throw new NotFoundException(BOOKING_MESSAGES.notFound);
    if (appointment.state !== 'BOOKED' && appointment.state !== 'IN_PROGRESS')
      throw new ConflictException(BOOKING_MESSAGES.meetingUnavailable);
    if (appointment.state === 'BOOKED') {
      const now = Date.now();
      const opensAt =
        appointment.startTime.getTime() - MEETING.opensMinutesBefore * 60000;
      if (now < opensAt)
        throw new BadRequestException(BOOKING_MESSAGES.meetingNotOpen);
      if (now > appointment.endTime.getTime())
        throw new BadRequestException(BOOKING_MESSAGES.meetingEnded);
    }
    const roomName =
      appointment.jitsiRoomName ??
      (await this.repository.nameMeetingRoom(
        appointment.id,
        `${MEETING.roomPrefix}${randomUUID()}`,
      ));
    return new MeetingResponseDto(
      `${MEETING.baseUrl}/${encodeURIComponent(roomName)}`,
    );
  }

  findMine(
    user: SessionUser,
    page: OffsetPaginationDto,
  ): Promise<PaginatedResult<BookingResponseDto>> {
    return paginateQuery(
      page,
      (options) => this.repository.findManyForAdvisee(user.id, options),
      () => this.repository.countForAdvisee(user.id),
      (item) => new BookingResponseDto(item),
    );
  }

  async findAdvisorMine(
    user: SessionUser,
    page: OffsetPaginationDto,
  ): Promise<PaginatedResult<AdvisorBookingResponseDto>> {
    const result = await paginateQuery(
      page,
      (options) => this.repository.findManyForAdvisor(user.id, options),
      () => this.repository.countForAdvisor(user.id),
      (item) => item,
    );
    const items = await Promise.all(
      result.items.map(
        async (item) =>
          new AdvisorBookingResponseDto(item, await this.picturesOf(item)),
      ),
    );
    return { ...result, items };
  }

  async findAdvisorOne(
    user: SessionUser,
    bookingId: string,
  ): Promise<AdvisorBookingDetailResponseDto> {
    const appointment = await this.repository.findDetailForAdvisor(
      bookingId,
      user.id,
    );
    if (!appointment) throw new NotFoundException(BOOKING_MESSAGES.notFound);
    return new AdvisorBookingDetailResponseDto(
      appointment,
      await this.picturesOf(appointment),
    );
  }

  /** A booking's two pictures as URLs: each key kept when it is one already, presigned when stored. */
  private async picturesOf(
    appointment: AdvisorAppointment,
  ): Promise<AdvisorBookingPictures> {
    const [adviseeAvatarUrl, serviceImageUrl] = await Promise.all([
      this.pictureUrl(appointment.adviseeAvatarKey),
      this.pictureUrl(appointment.serviceImageKey),
    ]);
    return { adviseeAvatarUrl, serviceImageUrl };
  }

  /** A picture that cannot be signed is left out (null) rather than failing the list it sits in. */
  private async pictureUrl(key: string | null): Promise<string | null> {
    if (!key) return null;
    if (isAbsoluteUrl(key)) return key;
    try {
      return await this.storage.createDownloadUrl(
        key,
        BOOKING_PICTURE_URL_EXPIRY_SECONDS,
      );
    } catch (error: unknown) {
      this.logger.warn(
        `Could not presign booking picture ${key}; it is left out of the response.`,
        error instanceof Error ? error.stack : undefined,
      );
      return null;
    }
  }

  cancelAsAdvisee(
    user: SessionUser,
    bookingId: string,
  ): Promise<BookingResponseDto> {
    return this.cancel(
      this.repository.findForAdvisee(bookingId, user.id),
      user.id,
    );
  }

  cancelAsAdvisor(
    user: SessionUser,
    bookingId: string,
  ): Promise<BookingResponseDto> {
    return this.cancel(
      this.repository.findForAdvisor(bookingId, user.id),
      user.id,
    );
  }

  async start(
    user: SessionUser,
    bookingId: string,
  ): Promise<BookingResponseDto> {
    await this.assertAdvisorOwns(bookingId, user.id);
    return this.applyTransition(bookingId, 'IN_PROGRESS', {
      state: 'IN_PROGRESS',
    });
  }

  async complete(
    user: SessionUser,
    bookingId: string,
  ): Promise<BookingResponseDto> {
    await this.assertAdvisorOwns(bookingId, user.id);
    return this.applyTransition(bookingId, 'COMPLETED', { state: 'COMPLETED' });
  }

  async recordNoShow(
    user: SessionUser,
    bookingId: string,
  ): Promise<BookingResponseDto> {
    const appointment = await this.assertAdvisorOwns(bookingId, user.id);
    if (appointment.startTime > new Date())
      throw new BadRequestException(BOOKING_MESSAGES.noShowTooEarly);
    return this.applyTransition(bookingId, 'NO_SHOW', { state: 'NO_SHOW' });
  }

  async findRescheduleSlots(
    user: SessionUser,
    bookingId: string,
    query: SlotRangeQueryDto,
  ): Promise<AvailabilitySlotResponseDto[]> {
    const original = await this.repository.findForAdvisee(bookingId, user.id);
    if (!original) throw new NotFoundException(BOOKING_MESSAGES.notFound);
    if (!canTransition(original.state, 'CANCELLED'))
      throw this.invalidTransition('CANCELLED');
    this.assertMayReschedule(original);
    const cancellation = await this.cancellationValues(original, user.id);
    const slots = await this.availability.findRescheduleSlots(
      original,
      query,
      cancellation.blocksAvailability === false,
    );
    const latest = latestRescheduleStart(original);
    return slots.filter((slot) => slot.startTime <= latest);
  }

  /**
   * A reschedule is a cancellation plus a replacement booking rather than an update in
   * place, so the original row survives as history and the replacement carries the
   * payment state the Advisee already reached, and the chat room: the two people
   * carry on the conversation they already had rather than starting a second one.
   */
  async reschedule(
    user: SessionUser,
    bookingId: string,
    dto: RescheduleBookingDto,
  ): Promise<BookingResponseDto> {
    const original = await this.repository.findForAdvisee(bookingId, user.id);
    if (!original) throw new NotFoundException(BOOKING_MESSAGES.notFound);
    const startTime = this.parseStartTime(dto.startTime);
    // A booking already cancelled or under way is refused by the transaction below.
    if (canTransition(original.state, 'CANCELLED')) {
      this.assertMayReschedule(original);
      if (startTime > latestRescheduleStart(original))
        throw new BadRequestException(BOOKING_MESSAGES.rescheduleTooFar);
    }
    const cancellation = await this.cancellationValues(original, user.id);
    const replacement = await this.claimSlot(() =>
      this.repository.rescheduleWithSchedulingLock(
        original.advisorId,
        bookingId,
        ALLOWED_SOURCE_STATES.CANCELLED,
        cancellation,
        async (current) => ({
          // Keep the booked duration even if the package has since changed.
          ...(await this.scheduledValues({
            kind: 'replacement',
            original: current,
            startTime,
            releaseOriginal: cancellation.blocksAvailability === false,
          })),
          state: current.state,
          // A move the Advisor's no-show forced does not use up the Advisee's one.
          rescheduledOnce:
            current.rescheduledOnce || !isAdvisorLate(current, new Date()),
          originalStartTime: current.originalStartTime ?? current.startTime,
          chatRoomId: current.chatRoomId,
        }),
      ),
    );
    if (!replacement) throw this.invalidTransition('CANCELLED');
    // Only the Advisee reschedules, so the Advisor is the one to tell.
    await this.notifyChange(
      replacement,
      replacement.advisorId,
      'BOOKING_RESCHEDULED',
      BOOKING_NOTIFICATION_TITLES.rescheduled,
    );
    return new BookingResponseDto(replacement);
  }

  /**
   * The payment module's seam into the state machine. It is idempotent because a
   * signed webhook may be redelivered: an appointment that already left
   * `PENDING_PAYMENT` is returned unchanged rather than rejected.
   */
  async confirmPayment(bookingId: string): Promise<BookingResponseDto> {
    const appointment = await this.repository.transition(
      bookingId,
      ALLOWED_SOURCE_STATES.BOOKED,
      { state: 'BOOKED' },
    );
    if (appointment) {
      await this.notifyConfirmed(appointment);
      return new BookingResponseDto(appointment);
    }
    const existing = await this.repository.findById(bookingId);
    if (!existing) throw new NotFoundException(BOOKING_MESSAGES.notFound);
    return new BookingResponseDto(existing);
  }

  /**
   * Tells both parties. Only the call that actually moved the appointment to BOOKED gets here, so a
   * redelivered webhook does not notify twice. A failure here must not undo the payment.
   */
  private async notifyConfirmed(appointment: Appointment): Promise<void> {
    try {
      const service = await this.repository.findPublishedService(
        appointment.serviceId,
      );
      // The Service's name is its stored text in both languages: `findPublishedService` reads the
      // row itself, not its translations. Only the date is written the way each language writes one.
      const describe = (dateLocale: string) => {
        const when = new Intl.DateTimeFormat(dateLocale, {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: 'Asia/Bangkok',
        }).format(appointment.startTime);
        return service ? `${service.name} · ${when}` : when;
      };
      const content = describe('th-TH');
      const contentEn = describe('en-GB');
      await Promise.all([
        this.notifications.notify({
          ownerId: appointment.adviseeId,
          type: 'BOOKING_CONFIRMED',
          title: BOOKING_NOTIFICATION_TITLES.confirmed.th,
          content,
          en: {
            title: BOOKING_NOTIFICATION_TITLES.confirmed.en,
            content: contentEn,
          },
          resourceId: appointment.id,
        }),
        this.notifications.notify({
          ownerId: appointment.advisorId,
          type: 'BOOKING_RECEIVED',
          title: BOOKING_NOTIFICATION_TITLES.received.th,
          content,
          en: {
            title: BOOKING_NOTIFICATION_TITLES.received.en,
            content: contentEn,
          },
          resourceId: appointment.id,
        }),
      ]);
    } catch (error: unknown) {
      this.logger.warn(
        `Could not notify booking ${appointment.id}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }

  private async cancel(
    lookup: Promise<Appointment | undefined>,
    cancelledByUserId: string,
  ): Promise<BookingResponseDto> {
    const appointment = await lookup;
    if (!appointment) throw new NotFoundException(BOOKING_MESSAGES.notFound);
    const cancelled = await this.applyTransition(
      appointment.id,
      'CANCELLED',
      await this.cancellationValues(appointment, cancelledByUserId),
    );
    // Whoever cancelled knows; the other person is told.
    await this.notifyChange(
      appointment,
      cancelledByUserId === appointment.adviseeId
        ? appointment.advisorId
        : appointment.adviseeId,
      'BOOKING_CANCELLED',
      BOOKING_NOTIFICATION_TITLES.cancelled,
    );
    return cancelled;
  }

  /**
   * "Service · date and time" in Thai and English. The Service's name is its stored text in both
   * languages: `findPublishedService` reads the row itself, not its translations. Only the date is
   * written the way each language writes one.
   */
  private async sessionLabels(
    appointment: Appointment,
  ): Promise<{ th: string; en: string }> {
    const service = await this.repository.findPublishedService(
      appointment.serviceId,
    );
    const describe = (dateLocale: string) => {
      const when = new Intl.DateTimeFormat(dateLocale, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Bangkok',
      }).format(appointment.startTime);
      return service ? `${service.name} · ${when}` : when;
    };
    return { th: describe('th-TH'), en: describe('en-GB') };
  }

  /** Tells one person a session was cancelled or moved. A failure must not undo the change. */
  private async notifyChange(
    appointment: Appointment,
    ownerId: string,
    type: 'BOOKING_CANCELLED' | 'BOOKING_RESCHEDULED',
    title: { th: string; en: string },
  ): Promise<void> {
    try {
      const labels = await this.sessionLabels(appointment);
      await this.notifications.notify({
        ownerId,
        type,
        title: title.th,
        content: labels.th,
        en: { title: title.en, content: labels.en },
        resourceId: appointment.id,
      });
    } catch (error: unknown) {
      this.logger.warn(
        `Could not notify booking ${appointment.id}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }

  /**
   * `blocksAvailability` is the whole mechanism for giving the time back: both the
   * partial exclusion constraint and slot derivation read that column.
   */
  private async cancellationValues(
    appointment: Appointment,
    cancelledByUserId: string,
  ): Promise<AppointmentUpdate> {
    const global = await this.availability.getGlobal(appointment.advisorId);
    const cancelledAt = new Date();
    return {
      state: 'CANCELLED',
      cancelledAt,
      cancelledByUserId,
      blocksAvailability: !reopensAvailability(
        appointment.startTime,
        cancelledAt,
        global.minimumBookingNoticeMinutes,
      ),
    };
  }

  private async applyTransition(
    bookingId: string,
    target: TransitionTarget,
    values: AppointmentUpdate,
  ): Promise<BookingResponseDto> {
    const appointment = await this.repository.transition(
      bookingId,
      ALLOWED_SOURCE_STATES[target],
      values,
    );
    if (!appointment) throw this.invalidTransition(target);
    return new BookingResponseDto(appointment);
  }

  private async assertAdvisorOwns(
    bookingId: string,
    advisorId: string,
  ): Promise<Appointment> {
    const appointment = await this.repository.findForAdvisor(
      bookingId,
      advisorId,
    );
    if (!appointment) throw new NotFoundException(BOOKING_MESSAGES.notFound);
    return appointment;
  }

  private async scheduledValues(
    request: SchedulingRequest,
  ): Promise<NewAppointment> {
    const { serviceId, advisorId, adviseeId, packageId } =
      request.kind === 'replacement' ? request.original : request;
    const slot =
      request.kind === 'replacement'
        ? await this.availability.findReplacementSlotAt(
            request.original,
            request.startTime,
            request.releaseOriginal,
          )
        : await this.availability.findSlotAt(
            serviceId,
            request.startTime,
            adviseeId,
            packageId,
            request.trial,
          );
    if (!slot) throw new BadRequestException(BOOKING_MESSAGES.unavailable);
    const global = await this.availability.getGlobal(advisorId);
    // A replacement stays what the original was; a new free trial is booked without payment.
    const type =
      request.kind === 'replacement'
        ? request.original.type
        : newType(request.trial);
    return {
      serviceId,
      packageId: packageId ?? null,
      advisorId,
      adviseeId,
      type,
      ...(request.kind === 'new' && type === 'TRIAL'
        ? { state: 'BOOKED' as const }
        : {}),
      startTime: slot.startTime,
      endTime: slot.endTime,
      unavailableUntil: new Date(
        slot.endTime.getTime() + global.bufferMinutes * 60000,
      ),
    };
  }

  private assertMayReschedule(appointment: Appointment): void {
    const refusal = rescheduleRefusal(appointment, new Date());
    if (refusal) throw new ConflictException(refusal);
  }

  private parseStartTime(value: string): Date {
    const startTime = new Date(value);
    if (Number.isNaN(startTime.getTime()))
      throw new BadRequestException(BOOKING_MESSAGES.unavailable);
    return startTime;
  }

  /** The exclusion constraint, not the application, decides the last writer. */
  private async claimSlot<T>(claim: () => Promise<T>): Promise<T> {
    try {
      return await claim();
    } catch (error: unknown) {
      if (isExclusionViolation(error))
        throw new ConflictException(BOOKING_MESSAGES.conflict);
      throw error;
    }
  }

  private invalidTransition(target: TransitionTarget): ConflictException {
    return new ConflictException(
      invalidTransitionMessage(target, ALLOWED_SOURCE_STATES[target]),
    );
  }
}

/** What a new booking is: the advisee's free trial, or a paid consultation. */
function newType(trial: boolean): Appointment['type'] {
  return trial ? 'TRIAL' : 'CONSULTATION';
}

function isExclusionViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23P01'
  );
}
