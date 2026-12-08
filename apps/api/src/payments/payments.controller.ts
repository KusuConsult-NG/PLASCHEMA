import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  RawBodyRequest,
  Req,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AuthUser } from '@ace/shared-types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { PaymentsService } from './payments.service';

/**
 * Paystack webhook endpoint.
 * Authenticated strictly via HMAC-SHA512 `x-paystack-signature` over `req.rawBody`.
 */
@Controller('api/webhooks')
export class PaymentWebhookController {
  constructor(private readonly payments: PaymentsService) {}

  @SkipThrottle()
  @HttpCode(200)
  @Post('paystack')
  async paystackWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-paystack-signature') signature: string | undefined,
    @Body() payload: unknown,
  ) {
    return this.payments.handleWebhook(req.rawBody, signature, payload);
  }
}

/**
 * Operator-authenticated payment management endpoints (initiate & verify status).
 */
@Controller('api/payments')
@UseGuards(JwtAuthGuard, RolesGuard)
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @Roles('OWNER', 'ADMIN', 'VIEWER')
  async list(
    @Req() req: { user: AuthUser },
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    return this.payments.listPayments(req.user.organizationId, { status, search });
  }

  @Post('initiate')
  @Roles('OWNER', 'ADMIN')
  async initiate(
    @Req() req: { user: AuthUser },
    @Body()
    body: {
      contactId: string;
      planType: string;
      amountNaira?: number;
      notes?: string;
      email?: string;
    },
  ) {
    if (!body?.contactId) throw new BadRequestException('contactId is required');
    if (!body?.planType) throw new BadRequestException('planType is required');
    return this.payments.initiateEnrolmentPayment(req.user.organizationId, body.contactId, {
      planType: body.planType,
      amountNaira: body.amountNaira,
      notes: body.notes,
      email: body.email,
    });
  }

  @Get('status/:reference')
  @Roles('OWNER', 'ADMIN', 'VIEWER')
  async status(@Req() req: { user: AuthUser }, @Param('reference') reference: string) {
    return this.payments.verifyAndProcessPayment(reference, {
      organizationId: req.user.organizationId,
    });
  }

  @Get(':reference/receipt')
  @Roles('OWNER', 'ADMIN', 'VIEWER')
  async receipt(@Req() req: { user: AuthUser }, @Param('reference') reference: string) {
    return this.payments.getReceipt(req.user.organizationId, reference);
  }
}

/**
 * Public redirect verification callback after checkout (Paystack `callback_url`).
 * Returns minimal non-PII status so an enrollee's browser sees immediate confirmation.
 */
@Controller('api/public/payments')
export class PublicPaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('verify/:reference')
  async verifyPublic(@Param('reference') reference: string) {
    const result = await this.payments.verifyAndProcessPayment(reference);
    let receipt: any = null;
    if (result.contactId) {
      try {
        const contact = await this.payments.getPublicCardSummary(reference);
        receipt = contact;
      } catch {
        /* non-fatal */
      }
    }
    return {
      ok: result.ok,
      reference: result.reference,
      status: result.status,
      enrolleeId: receipt?.enrolleeId ?? result.enrolment?.enrolleeId ?? null,
      coverStatus: receipt?.coverStatus ?? result.enrolment?.coverStatus ?? null,
      enrollmentStatus: result.enrolment?.enrollmentStatus ?? null,
      receiptNumber: receipt?.receiptNumber ?? null,
      planType: receipt?.planType ?? null,
      primaryFacility: receipt?.primaryFacility ?? null,
      lga: receipt?.lga ?? null,
      effectiveFrom: receipt?.effectiveFrom ?? null,
      expiresAt: receipt?.expiresAt ?? null,
      amountNaira: result.amountNaira ?? receipt?.amountNaira ?? null,
    };
  }
}
