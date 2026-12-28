import { ApiProperty } from '@nestjs/swagger';
import type { InferSelectModel } from 'drizzle-orm';
import type { serviceAppointments } from '@/database/schema';
import type { AdviseeOptions } from '../booking-policy';
import { BookingResponseDto } from './booking-response.dto';

export class AdviseeOptionsResponseDto implements AdviseeOptions {
  @ApiProperty() canReschedule!: boolean;
  /** Why not, in words for the Advisee; null when they can. */
  @ApiProperty({ nullable: true, type: String })
  rescheduleRefusal!: string | null;
  /** The latest start a reschedule may pick; null when they cannot reschedule. */
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  latestRescheduleStart!: Date | null;
  @ApiProperty() canCancel!: boolean;
  /** 0, 0.5 or 1 of the fee if cancelled now; null when nothing was paid or it cannot be cancelled. */
  @ApiProperty({ enum: [0, 0.5, 1], nullable: true, type: Number })
  refundShare!: number | null;
}

/** One booking, as `GET /bookings/:bookingId` returns it. */
export class BookingDetailResponseDto extends BookingResponseDto {
  /** What the Advisee may do right now; null when the Advisor is the one reading. */
  @ApiProperty({ nullable: true, type: AdviseeOptionsResponseDto })
  adviseeOptions: AdviseeOptionsResponseDto | null;

  constructor(
    appointment: InferSelectModel<typeof serviceAppointments>,
    adviseeOptions: AdviseeOptions | null,
  ) {
    super(appointment);
    this.adviseeOptions = adviseeOptions;
  }
}
