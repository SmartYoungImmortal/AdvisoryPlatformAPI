import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  ApiCreate,
  ApiGetMany,
  ApiGetOne,
  ApiGetPaginated,
  ApiUpdate,
} from '@/common/decorators/api-docs.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { ResponseMessage } from '@/common/decorators/response-message.decorator';
import { OffsetPaginationDto } from '@/common/pagination/offset-pagination.dto';
import type { PaginatedResult } from '@/common/pagination/offset-pagination.dto';
import type { SessionUser } from '@/modules/auth/auth.config';
import { BOOKING_MESSAGES } from './bookings.constants';
import { BookingsService } from './bookings.service';
import { AdviseeBookingResponseDto } from './dtos/advisee-booking-response.dto';
import { BookingResponseDto } from './dtos/booking-response.dto';
import { CreateBookingDto } from './dtos/create-booking.dto';
import { MeetingResponseDto } from './dtos/meeting-response.dto';
import {
  AvailabilitySlotResponseDto,
  SlotRangeQueryDto,
} from '@/modules/availability/dtos/availability.dto';
import { RescheduleBookingDto } from './dtos/reschedule-booking.dto';

@ApiTags('Bookings')
@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}
  @Post()
  @ResponseMessage(BOOKING_MESSAGES.created)
  @ApiCreate(BookingResponseDto, { name: 'Booking' })
  create(
    @CurrentUser() user: SessionUser,
    @Body() dto: CreateBookingDto,
  ): Promise<BookingResponseDto> {
    return this.bookings.create(user, dto);
  }
  @Get('me')
  @ApiGetPaginated(AdviseeBookingResponseDto, { name: 'Booking' })
  findMine(
    @CurrentUser() user: SessionUser,
    @Query() query: OffsetPaginationDto,
  ): Promise<PaginatedResult<AdviseeBookingResponseDto>> {
    return this.bookings.findMine(user, query);
  }
  @Get(':bookingId')
  @ApiGetOne(BookingResponseDto, { name: 'Booking' })
  findOne(
    @CurrentUser() user: SessionUser,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
  ): Promise<BookingResponseDto> {
    return this.bookings.findOne(user, bookingId);
  }
  @Post(':bookingId/meeting')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage(BOOKING_MESSAGES.meetingOpened)
  @ApiUpdate(MeetingResponseDto, { name: 'Meeting' })
  openMeeting(
    @CurrentUser() user: SessionUser,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
  ): Promise<MeetingResponseDto> {
    return this.bookings.openMeeting(user, bookingId);
  }
  @Post(':bookingId/cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage(BOOKING_MESSAGES.cancelled)
  @ApiUpdate(BookingResponseDto, { name: 'Booking' })
  cancel(
    @CurrentUser() user: SessionUser,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
  ): Promise<BookingResponseDto> {
    return this.bookings.cancelAsAdvisee(user, bookingId);
  }
  @Get(':bookingId/reschedule-slots')
  @ApiGetMany(AvailabilitySlotResponseDto, { name: 'Rescheduling slots' })
  findRescheduleSlots(
    @CurrentUser() user: SessionUser,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Query() query: SlotRangeQueryDto,
  ): Promise<AvailabilitySlotResponseDto[]> {
    return this.bookings.findRescheduleSlots(user, bookingId, query);
  }
  @Post(':bookingId/reschedule')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage(BOOKING_MESSAGES.rescheduled)
  @ApiUpdate(BookingResponseDto, { name: 'Booking' })
  reschedule(
    @CurrentUser() user: SessionUser,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() dto: RescheduleBookingDto,
  ): Promise<BookingResponseDto> {
    return this.bookings.reschedule(user, bookingId, dto);
  }
}
