import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { AuthUser } from '@ace/shared-types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import {
  ProviderVerificationService,
  type ProviderServiceType,
} from './provider-verification.service';

@Controller('api/provider')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ProviderVerificationController {
  constructor(private readonly verification: ProviderVerificationService) {}

  @Post('verify-card')
  async verifyCard(
    @Req() req: { user: AuthUser },
    @Body()
    body: {
      query: string;
      facilityName?: string;
      serviceType?: ProviderServiceType;
    },
  ) {
    return this.verification.verifyCard(
      req.user.organizationId,
      req.user.fullName || req.user.email || 'Provider Desk',
      body,
    );
  }

  @Get('verifications')
  async listVerifications(@Req() req: { user: AuthUser }) {
    return this.verification.listRecentVerifications(req.user.organizationId);
  }
}
