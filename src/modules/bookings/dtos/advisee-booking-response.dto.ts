import { ApiProperty } from '@nestjs/swagger';
import type { AdviseeAppointment } from '../bookings.repository';
import { BookingResponseDto } from './booking-response.dto';

/**
 * A booking in `GET /bookings/me`: the shared booking fields plus the service's
 * name and first photograph, which stay readable after the service is hidden.
 */
export class AdviseeBookingResponseDto extends BookingResponseDto {
  @ApiProperty() serviceName: string;
  /** The service's first photograph (presigned for an hour when stored), or null without one. */
  @ApiProperty({ type: String, nullable: true }) serviceImageUrl: string | null;

  constructor(
    appointment: AdviseeAppointment,
    serviceImageUrl: string | null = null,
  ) {
    super(appointment);
    this.serviceName = appointment.serviceName;
    this.serviceImageUrl = serviceImageUrl;
  }
}
