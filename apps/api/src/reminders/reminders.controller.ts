import { Body, Controller, Get, Header, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { RequestUser } from '../common/types/request-user';
import {
  CreateDealReminderDto, CreateFollowUpDto, ReminderQueryDto, SendReminderDto, SnoozeReminderDto,
  StopReminderDto, UpdateReminderDto,
} from './reminders.dto';
import { RemindersService } from './reminders.service';

function ctx(req: Request) {
  return {
    ipAddress: (req.headers['x-forwarded-for'] as string) ?? req.ip,
    userAgent: req.headers['user-agent'],
  };
}

// Reminders go out from the firm's mailbox, so they use the Mail permissions.
@ApiTags('Reminders')
@ApiBearerAuth()
@Controller('reminders')
export class RemindersController {
  constructor(private readonly svc: RemindersService) {}

  @Get() @RequirePermissions('mail:read') @Header('Cache-Control', 'no-store')
  list(@CurrentUser() u: RequestUser, @Query() q: ReminderQueryDto) { return this.svc.list(u, q); }

  /** Counts for the badge, and whether sending / reply tracking is set up. */
  @Get('status') @RequirePermissions('mail:read') @Header('Cache-Control', 'no-store')
  status(@CurrentUser() u: RequestUser) { return this.svc.status(u); }

  @Get('deal/:dealId') @RequirePermissions('mail:read') @Header('Cache-Control', 'no-store')
  forDeal(@CurrentUser() u: RequestUser, @Param('dealId') dealId: string) { return this.svc.forDeal(u, dealId); }

  @Post('deal/:dealId') @RequirePermissions('mail:send')
  createForDeal(@CurrentUser() u: RequestUser, @Param('dealId') dealId: string, @Body() dto: CreateDealReminderDto, @Req() r: Request) {
    return this.svc.createForDeal(u, dealId, dto, ctx(r));
  }

  @Post('follow-up') @RequirePermissions('mail:send')
  createFollowUp(@CurrentUser() u: RequestUser, @Body() dto: CreateFollowUpDto, @Req() r: Request) {
    return this.svc.createFollowUp(u, dto, ctx(r));
  }

  /** Runs the sweep now: queue deadlines, follow deal changes, look for replies. */
  @Post('sweep') @RequirePermissions('mail:send')
  sweep(@CurrentUser() u: RequestUser) { return this.svc.sweep(u.companyId); }

  @Patch(':id') @RequirePermissions('mail:send')
  update(@CurrentUser() u: RequestUser, @Param('id') id: string, @Body() dto: UpdateReminderDto, @Req() r: Request) {
    return this.svc.update(u, id, dto, ctx(r));
  }

  @Post(':id/send') @RequirePermissions('mail:send')
  send(@CurrentUser() u: RequestUser, @Param('id') id: string, @Body() dto: SendReminderDto, @Req() r: Request) {
    return this.svc.send(u, id, dto, ctx(r));
  }

  @Post(':id/snooze') @RequirePermissions('mail:send')
  snooze(@CurrentUser() u: RequestUser, @Param('id') id: string, @Body() dto: SnoozeReminderDto, @Req() r: Request) {
    return this.svc.snooze(u, id, dto, ctx(r));
  }

  @Post(':id/stop') @RequirePermissions('mail:send')
  stop(@CurrentUser() u: RequestUser, @Param('id') id: string, @Body() dto: StopReminderDto, @Req() r: Request) {
    return this.svc.stop(u, id, dto, ctx(r));
  }

  @Post(':id/resume') @RequirePermissions('mail:send')
  resume(@CurrentUser() u: RequestUser, @Param('id') id: string, @Req() r: Request) {
    return this.svc.resume(u, id, ctx(r));
  }
}
