import { Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthUser } from '@ace/shared-types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RenewalReminderService } from './renewal-reminder.service';

@Controller('api/enrolments')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EnrolmentController {
  constructor(private readonly renewals: RenewalReminderService) {}

  @Get()
  async list(
    @Req() req: { user: AuthUser },
    @Query('tab') tab?: string,
    @Query('search') search?: string,
  ) {
    return this.renewals.listEnrolmentsAndRenewals(req.user.organizationId, { tab, search });
  }

  @Post(':contactId/renewal-reminder')
  @Roles('OWNER', 'ADMIN', 'AGENT')
  async sendReminder(
    @Req() req: { user: AuthUser },
    @Param('contactId') contactId: string,
  ) {
    return this.renewals.sendRenewalReminder(req.user.organizationId, contactId);
  }

  @Post('renewals/sweep')
  @Roles('OWNER', 'ADMIN')
  async runSweep(@Req() req: { user: AuthUser }) {
    return this.renewals.sweepOrganization(req.user.organizationId);
  }
}
