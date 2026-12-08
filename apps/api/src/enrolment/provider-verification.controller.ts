import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { AuthUser } from '@ace/shared-types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import {
  ProviderVerificationService,
  type ProviderServiceType,
} from './provider-verification.service';

@Controller('api/provider')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ProviderVerificationController {
  constructor(private readonly verification: ProviderVerificationService) {}

  @Post('verify-card')
  @Roles('OWNER', 'ADMIN', 'PROVIDER')
  async verifyCard(
    @Req() req: { user: AuthUser },
    @Body()
    body: {
      query: string;
      facilityName?: string;
      serviceType?: ProviderServiceType;
    },
  ) {
    // A PROVIDER account is locked to its admin-assigned accredited facility.
    const effectiveFacility =
      String(req.user.role).toUpperCase() === 'PROVIDER'
        ? req.user.providerFacility || 'Accredited Provider Desk'
        : body.facilityName;
    return this.verification.verifyCard(
      req.user.organizationId,
      req.user.fullName || req.user.email || 'Provider Desk',
      {
        ...body,
        facilityName: effectiveFacility,
      },
    );
  }

  @Get('verifications')
  @Roles('OWNER', 'ADMIN', 'PROVIDER')
  async listVerifications(@Req() req: { user: AuthUser }) {
    const facilityFilter =
      String(req.user.role).toUpperCase() === 'PROVIDER'
        ? req.user.providerFacility || '__UNASSIGNED_PROVIDER__'
        : undefined;
    return this.verification.listRecentVerifications(req.user.organizationId, facilityFilter);
  }
}
