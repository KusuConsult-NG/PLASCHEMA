import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthUser } from '@ace/shared-types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RenewalReminderService } from './renewal-reminder.service';
import { ProviderVerificationService } from './provider-verification.service';

@Controller('api/enrolments')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EnrolmentController {
  constructor(
    private readonly renewals: RenewalReminderService,
    private readonly providerVerification: ProviderVerificationService,
  ) {}

  @Get()
  async list(
    @Req() req: { user: AuthUser },
    @Query('tab') tab?: string,
    @Query('search') search?: string,
    @Query('scheme') scheme?: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.renewals.listEnrolmentsAndRenewals(req.user.organizationId, {
      tab,
      search,
      scheme,
      status,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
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

  @Get(':contactId/card')
  async getCard(
    @Req() req: { user: AuthUser },
    @Param('contactId') contactId: string,
  ) {
    return this.providerVerification.getOrIssueInsuranceCard(req.user.organizationId, contactId);
  }

  @Patch(':contactId/facility')
  @Roles('OWNER', 'ADMIN')
  async assignFacility(
    @Req() req: { user: AuthUser },
    @Param('contactId') contactId: string,
    @Body() body: { facilityName: string },
  ) {
    return this.renewals.assignPrimaryFacility(
      req.user.organizationId,
      contactId,
      body?.facilityName ?? '',
      req.user.fullName || req.user.email || 'PLASCHEMA Admin',
    );
  }

  @Patch(':contactId/review')
  @Roles('OWNER', 'ADMIN', 'AGENT')
  async reviewEnrolment(
    @Req() req: { user: AuthUser },
    @Param('contactId') contactId: string,
    @Body() body: { decision: 'APPROVE' | 'ALLOW_UPDATE' | 'DECLINE'; note?: string },
  ) {
    return this.renewals.reviewEnrolment(
      req.user.organizationId,
      contactId,
      body?.decision,
      req.user.fullName || req.user.email || 'PLASCHEMA Admin',
      body?.note,
    );
  }
}
