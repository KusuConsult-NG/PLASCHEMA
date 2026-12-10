import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { prisma } from '@ace/database';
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

  /**
   * Bulk-upsert normalized PLASCHEMA enrollee registry rows (OWNER / ADMIN only).
   * Scoped strictly to req.user.organizationId so callers can stream large
   * official exports (Formal, BHCPF, Equity, Informal) over HTTPS in batches.
   */
  @Post('registry/batch')
  @Roles('OWNER', 'ADMIN')
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  async importRegistryBatch(
    @Req() req: { user: AuthUser },
    @Body() body: { rows?: Array<Record<string, unknown>> },
  ) {
    const rows = Array.isArray(body?.rows) ? body.rows : null;
    if (!rows || rows.length === 0) {
      throw new BadRequestException('rows must be a non-empty array');
    }
    if (rows.length > 10_000) {
      throw new BadRequestException('rows batch cannot exceed 10,000 records');
    }
    const str = (v: unknown) => {
      if (v === null || v === undefined) return null;
      const s = String(v).trim();
      return s.length > 0 ? s : null;
    };
    const data = rows
      .map((r) => {
        const externalKey = str(r.externalKey);
        const fullName = str(r.fullName);
        const scheme = str(r.scheme);
        if (!externalKey || !fullName || !scheme) return null;
        return {
          organizationId: req.user.organizationId,
          externalKey,
          enrollmentId: str(r.enrollmentId),
          scheme,
          entityType: str(r.entityType),
          category: str(r.category),
          sectorName: str(r.sectorName),
          subSectorName: str(r.subSectorName),
          title: str(r.title),
          fullName,
          gender: str(r.gender),
          maritalStatus: str(r.maritalStatus),
          dateOfBirth: str(r.dateOfBirth),
          phoneNumber: str(r.phoneNumber),
          nin: str(r.nin),
          bloodGroup: str(r.bloodGroup),
          genotype: str(r.genotype),
          address: str(r.address),
          ward: str(r.ward),
          lga: str(r.lga),
          facilityName: str(r.facilityName),
          hmo: str(r.hmo) ?? 'PLASCHEMA',
          status: str(r.status) ?? 'ACTIVE',
          rawStatus: str(r.rawStatus),
          enrolledAt: str(r.enrolledAt),
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    if (data.length === 0) {
      return { inserted: 0, received: rows.length };
    }
    const result = await prisma.enrolleeRecord.createMany({
      data,
      skipDuplicates: true,
    });
    return { inserted: result.count, received: rows.length };
  }
}
