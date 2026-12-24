import { HELPLINE_NUMBERS } from '../helpline';
import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  prisma,
  callbackDueAt,
  outboundContactHoursFrom,
  PLATEAU_LGAS,
  resolveLga,
  normalizePhoneNumber,
  ensureContactForPhone,
  callbackReference,
  createTicketWithUniqueNumber,
  newReference,
} from '@ace/database';
import { PlaschemaEnrolmentService } from '../enrolment/enrolment.service';
import { ProviderVerificationService } from '../enrolment/provider-verification.service';
import { PaymentsService } from '../payments/payments.service';

/**
 * Citizen Web Self-Service Portal public endpoints.
 *
 * Strictly non-PII on every GET endpoint: never returns enrollee names, phone
 * numbers, emails, or private notes. Rate-limited to prevent abuse.
 */
@Controller('api/public/portal')
export class PortalController {
  constructor(
    private readonly enrolment: PlaschemaEnrolmentService,
    private readonly cards: ProviderVerificationService,
    private readonly payments: PaymentsService,
  ) {}
  private async resolvePrimaryOrg() {
    const org =
      (await prisma.organization.findFirst({
        where: { name: { contains: 'PLASCHEMA', mode: 'insensitive' } },
        select: { id: true, name: true },
      })) ??
      (await prisma.organization.findFirst({
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true },
      }));
    return org;
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('info')
  async info() {
    const org = await this.resolvePrimaryOrg();
    if (!org) {
      return { agencyName: 'PLASCHEMA', lgas: PLATEAU_LGAS, services: [], faqs: [] };
    }

    const [services, faqs] = await Promise.all([
      prisma.serviceOption.findMany({
        where: { organizationId: org.id, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, description: true, isNoCost: true },
        take: 30,
      }),
      prisma.faqEntry.findMany({
        where: { organizationId: org.id, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
        select: { id: true, question: true, answer: true, category: true },
        take: 30,
      }),
    ]);

    return {
      agencyName: org.name,
      helpline: HELPLINE_NUMBERS,
      lgas: PLATEAU_LGAS,
      services,
      faqs,
    };
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('facilities')
  async facilities(@Query('lga') lga?: string, @Query('search') search?: string) {
    const org = await this.resolvePrimaryOrg();
    if (!org) return { facilities: [], lgas: PLATEAU_LGAS };

    const canonicalLga = lga ? resolveLga(lga) : null;
    const where: any = { organizationId: org.id, isActive: true };
    if (canonicalLga) where.lga = canonicalLga;

    const all = await prisma.serviceLocation.findMany({
      where,
      orderBy: [{ lga: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, kind: true, lga: true, address: true },
      take: 500,
    });

    const q = search?.trim().toLowerCase();
    const facilities = q
      ? all.filter((f) =>
          `${f.name} ${f.kind ?? ''} ${f.lga} ${f.address ?? ''}`.toLowerCase().includes(q)
        )
      : all;

    return { facilities, lgas: PLATEAU_LGAS };
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('track/:reference')
  async track(@Param('reference') reference: string) {
    const ref = reference?.trim().toUpperCase();
    if (!ref || ref.length < 4) {
      throw new BadRequestException('Enter a valid case or callback reference number.');
    }

    const ticket = await prisma.ticket.findFirst({
      where: { ticketNumber: { equals: ref, mode: 'insensitive' } },
      select: {
        ticketNumber: true,
        caseStage: true,
        status: true,
        category: true,
        lga: true,
        createdAt: true,
        updatedAt: true,
        resolvedAt: true,
      },
    });

    if (ticket) {
      return {
        kind: 'case',
        reference: ticket.ticketNumber,
        stage: ticket.caseStage,
        status: ticket.status,
        category: ticket.category,
        lga: ticket.lga,
        resolved: ticket.caseStage === 'RESOLVED' || ticket.caseStage === 'CLOSED',
        createdAt: ticket.createdAt,
        updatedAt: ticket.updatedAt,
        resolvedAt: ticket.resolvedAt,
      };
    }

    const callback = await prisma.callbackRequest.findFirst({
      where: { reference: { equals: ref, mode: 'insensitive' } },
      select: {
        id: true,
        reference: true,
        status: true,
        dueAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (callback) {
      return {
        kind: 'callback',
        reference: callbackReference(callback),
        stage: callback.status,
        status: callback.status,
        resolved: callback.status === 'COMPLETED',
        dueAt: callback.dueAt,
        createdAt: callback.createdAt,
        updatedAt: callback.updatedAt,
      };
    }

    throw new NotFoundException(`No case or request found for reference ${ref}.`);
  }

  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @Post('enquire')
  async enquire(
    @Body()
    body: {
      requestType: 'enrolment' | 'renewal' | 'complaint' | 'enquiry';
      fullName: string;
      phoneNumber: string;
      lga?: string;
      planType?: string;
      category?: string;
      details: string;
    },
  ) {
    const fullName = body?.fullName?.trim();
    const phone = normalizePhoneNumber(body?.phoneNumber || '');
    const details = body?.details?.trim();
    if (!fullName || fullName.length < 2) throw new BadRequestException('Full name is required.');
    if (!phone) throw new BadRequestException('A valid Nigerian phone number is required.');
    if (!details || details.length < 5) throw new BadRequestException('Please describe your request.');

    const org = await this.resolvePrimaryOrg();
    if (!org) throw new BadRequestException('PLASCHEMA portal is not initialised yet.');

    const lga = body.lga ? resolveLga(body.lga) ?? body.lga.trim() : undefined;
    const contact = await ensureContactForPhone(prisma, org.id, phone, fullName);
    if (!contact) throw new BadRequestException('Could not save your contact details.');

    const prevMeta = (contact.metadata as Record<string, any>) || {};
    await prisma.contact.update({
      where: { id: contact.id },
      data: {
        ...(lga ? { city: lga } : {}),
        metadata: {
          ...prevMeta,
          ...(body.planType ? { planType: body.planType } : {}),
          ...(body.requestType === 'enrolment' ? { enrollmentStatus: 'PENDING_PORTAL' } : {}),
          ...(lga ? { lga } : {}),
        },
      },
    });

    if (body.requestType === 'complaint') {
      const ticket = await createTicketWithUniqueNumber((ticketNumber) =>
        prisma.ticket.create({
          data: {
            ticketNumber,
            organizationId: org.id,
            contactId: contact.id,
            subject: details.slice(0, 120),
            description: details,
            category: body.category || 'other',
            lga: lga || null,
            priority: 'MEDIUM',
            caseStage: 'RECEIVED',
            status: 'OPEN',
          },
        }),
      );
      return {
        ok: true,
        kind: 'case',
        reference: ticket.ticketNumber,
        message: 'Your complaint has been logged with PLASCHEMA. Keep your reference number to track progress.',
      };
    }

    const ref = await newReference(prisma.callbackRequest, org.id);
    const dueAt = callbackDueAt(await outboundContactHoursFrom(prisma, org.id));
    const cb = await prisma.callbackRequest.create({
      data: {
        organizationId: org.id,
        contactId: contact.id,
        phoneNumber: phone,
        reference: ref,
        reason: `[Web Portal · ${body.requestType}] ${body.planType ? `${body.planType} — ` : ''}${details}`,
        promisedText: 'A PLASCHEMA desk officer will call you back within 48 hours.',
        dueAt,
        status: 'PENDING',
      },
    });

    return {
      ok: true,
      kind: 'callback',
      reference: callbackReference(cb),
      message:
        body.requestType === 'enrolment' || body.requestType === 'renewal'
          ? 'Your request has been received. A PLASCHEMA desk officer will call you within 48 hours to complete your onboarding or renewal.'
          : 'Your enquiry has been logged. A PLASCHEMA desk officer will call you within 48 hours.',
    };
  }

  /**
   * End-to-end citizen self-service onboarding & renewal.
   *
   * 1. Captures beneficiary details, LGA, and the enrollee's chosen primary healthcare centre.
   * 2. Registers the enrolment & generates a unique PLASCHEMA Card ID (PLAS-YYYY-XXXXXX).
   * 3. Initiates Paystack checkout for paid plans (or activates immediately for Equity/BHCPF/Formal).
   */
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @Post('onboard')
  async onboard(
    @Body()
    body: {
      fullName?: string;
      title?: string;
      firstName?: string;
      middleName?: string;
      lastName?: string;
      phoneNumber: string;
      email?: string;
      dateOfBirth?: string;
      gender?: string;
      maritalStatus?: string;
      lga: string;
      facilityName?: string;
      hmo?: string;
      planType: string;
      idType?: string;
      idNumber?: string;
      passportPhotoDataUrl?: string;
      idDocumentDataUrl?: string;
      bloodGroup?: string;
      genotype?: string;
      residentialAddress?: string;
      stateOfResidence?: string;
      lgaOfResidence?: string;
      nextOfKin?: {
        firstName?: string;
        middleName?: string;
        lastName?: string;
        phoneNumber?: string;
        relationship?: string;
      };
      mode?: 'new' | 'renewal';
    },
  ) {
    const firstName = body?.firstName?.trim() || '';
    const middleName = body?.middleName?.trim() || '';
    const lastName = body?.lastName?.trim() || '';
    const fullName =
      body?.fullName?.trim() ||
      [firstName, middleName, lastName].filter(Boolean).join(' ').trim();
    const phone = normalizePhoneNumber(body?.phoneNumber || '');
    const lga = resolveLga(body?.lga);
    const planType = body?.planType?.trim() || 'Informal Sector (Individual)';
    const requestedFacility = body?.facilityName?.trim() || '';

    if (!fullName || fullName.length < 2) throw new BadRequestException('First name and last name are required.');
    if (!phone) throw new BadRequestException('A valid Nigerian phone number is required.');
    if (!lga) {
      throw new BadRequestException(`Select a valid Plateau State LGA (${PLATEAU_LGAS.join(', ')}).`);
    }

    const safeDataUrl = (val?: string) => {
      if (!val || typeof val !== 'string') return null;
      if (!val.startsWith('data:image/')) return null;
      // Guard payload size (~2MB base64 max per image)
      if (val.length > 2_800_000) {
        throw new BadRequestException('Uploaded image is too large. Please use an image under 2MB.');
      }
      return val;
    };
    const passportPhoto = safeDataUrl(body.passportPhotoDataUrl);
    const idDocument = safeDataUrl(body.idDocumentDataUrl);

    const org = await this.resolvePrimaryOrg();
    if (!org) throw new BadRequestException('PLASCHEMA portal is not initialised yet.');

    // Use the enrollee's chosen accredited healthcare centre (falling back to an LGA PHC only if omitted).
    let chosenFacility = requestedFacility;
    let facilityAssignedBy = 'ENROLLEE_SELECTED';
    if (!chosenFacility) {
      const lgaFacilities = await prisma.serviceLocation.findMany({
        where: { organizationId: org.id, lga, isActive: true },
        orderBy: [{ name: 'asc' }],
        take: 20,
      });
      const preferredPhc =
        lgaFacilities.find((f) => /primary|phc|clinic|health centre/i.test(`${f.kind ?? ''} ${f.name}`)) ??
        lgaFacilities[0];
      chosenFacility = preferredPhc
        ? `${preferredPhc.name} (${preferredPhc.lga})`
        : `Primary Health Centre (${lga})`;
      facilityAssignedBy = 'LGA_DEFAULT';
    }

    const contact = await ensureContactForPhone(prisma, org.id, phone, fullName);
    if (!contact) throw new BadRequestException('Could not save your enrolment details.');

    const prevMeta = (contact.metadata as Record<string, any>) || {};
    const effectiveFrom = new Date().toISOString().slice(0, 10);
    const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const finalFacility = requestedFacility || prevMeta.facility || chosenFacility;

    await prisma.contact.update({
      where: { id: contact.id },
      data: {
        fullName,
        ...(body.email?.trim() ? { email: body.email.trim() } : {}),
        ...(body.residentialAddress?.trim() ? { address: body.residentialAddress.trim() } : {}),
        city: lga,
        state: body.stateOfResidence?.trim() || 'Plateau',
        metadata: {
          ...prevMeta,
          title: body.title?.trim() || prevMeta.title || null,
          firstName: firstName || prevMeta.firstName || null,
          middleName: middleName || prevMeta.middleName || null,
          lastName: lastName || prevMeta.lastName || null,
          lga,
          lgaOfResidence: body.lgaOfResidence?.trim() || lga,
          stateOfResidence: body.stateOfResidence?.trim() || 'Plateau',
          planType,
          hmo: 'PLASCHEMA',
          dateOfBirth: body.dateOfBirth?.trim() || prevMeta.dateOfBirth || null,
          gender: body.gender?.trim() || prevMeta.gender || null,
          maritalStatus: body.maritalStatus?.trim() || prevMeta.maritalStatus || null,
          idType: body.idType?.trim() || prevMeta.idType || null,
          idNumber: body.idNumber?.trim() || prevMeta.idNumber || null,
          ...(passportPhoto ? { photoUrl: passportPhoto } : {}),
          ...(idDocument ? { idDocumentUrl: idDocument } : {}),
          bloodGroup: body.bloodGroup?.trim() || prevMeta.bloodGroup || null,
          genotype: body.genotype?.trim() || prevMeta.genotype || null,
          residentialAddress: body.residentialAddress?.trim() || prevMeta.residentialAddress || null,
          nextOfKin: body.nextOfKin
            ? {
                firstName: body.nextOfKin.firstName?.trim() || '',
                middleName: body.nextOfKin.middleName?.trim() || '',
                lastName: body.nextOfKin.lastName?.trim() || '',
                phoneNumber: body.nextOfKin.phoneNumber?.trim() || '',
                relationship: body.nextOfKin.relationship?.trim() || '',
              }
            : prevMeta.nextOfKin || null,
          facility: finalFacility,
          facilityAssignedBy,
          facilityAssignedAt: new Date().toISOString(),
          effectiveFrom: prevMeta.effectiveFrom || effectiveFrom,
          expiresAt,
          enrollmentStatus: 'PENDING_REVIEW',
          onboardingChannel: 'WEB_PORTAL',
          onboardingMode: body.mode || 'new',
        },
      },
    });

    // Sync with live/mock PLASCHEMA enrolment adapter if configured.
    await this.enrolment
      .createOrSyncEnrolment(org.id, contact.id, {
        fullName,
        phoneNumber: phone,
        lga,
        planType,
      })
      .catch(() => {});

    // Issue the unique PLASCHEMA Card ID (PLAS-YYYY-XXXXXX).
    const card = await this.cards.getOrIssueInsuranceCard(org.id, contact.id);

    // Initiate digital payment for paid informal-sector plans.
    const payment = await this.payments.initiateEnrolmentPayment(org.id, contact.id, {
      planType,
      email: body.email?.trim() || undefined,
    });

    if (payment.ok && 'noPaymentRequired' in payment && payment.noPaymentRequired) {
      // Equity / BHCPF / payroll-deducted Formal Sector: mark active immediately.
      const fresh = await prisma.contact.findUnique({ where: { id: contact.id } });
      const freshMeta = (fresh?.metadata as Record<string, any>) || {};
      await prisma.contact.update({
        where: { id: contact.id },
        data: {
          metadata: {
            ...freshMeta,
            coverStatus: 'ACTIVE',
            enrollmentStatus: 'ENROLLED_ACTIVE',
            paymentStatus: 'NO_PAYMENT_REQUIRED',
          },
        },
      });
      const activeCard = await this.cards.getOrIssueInsuranceCard(org.id, contact.id);
      return {
        ok: true,
        step: 'ACTIVE_CARD',
        paymentRequired: false,
        assignedFacility: activeCard.primaryFacility || finalFacility,
        card: {
          enrolleeId: activeCard.enrolleeId,
          fullName: activeCard.fullName,
          lga: activeCard.lga,
          planType: activeCard.planType,
          primaryFacility: activeCard.primaryFacility || finalFacility,
          coverStatus: 'ACTIVE',
          effectiveFrom: activeCard.effectiveFrom,
          expiresAt: activeCard.expiresAt,
          helpline: activeCard.helpline,
        },
      };
    }

    if (payment.ok && 'paymentUrl' in payment) {
      return {
        ok: true,
        step: 'PAYMENT_REQUIRED',
        paymentRequired: true,
        assignedFacility: card.primaryFacility || finalFacility,
        payment: {
          provider: payment.provider,
          reference: payment.reference,
          paymentUrl: payment.paymentUrl,
          amountNaira: payment.amountNaira,
          currency: payment.currency,
        },
        card: {
          enrolleeId: card.enrolleeId,
          fullName: card.fullName,
          lga: card.lga,
          planType: card.planType,
          primaryFacility: card.primaryFacility || finalFacility,
          coverStatus: 'PENDING',
          effectiveFrom: card.effectiveFrom,
          expiresAt: card.expiresAt,
          helpline: card.helpline,
        },
      };
    }

    // Payment provider unconfigured on this server: enrolment is saved with chosen facility + card ID, pending manual payment.
    return {
      ok: true,
      step: 'PENDING_PAYMENT',
      paymentRequired: true,
      assignedFacility: card.primaryFacility || finalFacility,
      reason: 'Online payment gateway is being configured. Your Card ID and chosen healthcare centre are saved — complete payment via PLASCHEMA helpline 0700-700-1111.',
      card: {
        enrolleeId: card.enrolleeId,
        fullName: card.fullName,
        lga: card.lga,
        planType: card.planType,
        primaryFacility: card.primaryFacility || finalFacility,
        coverStatus: 'PENDING',
        effectiveFrom: card.effectiveFrom,
        expiresAt: card.expiresAt,
        helpline: card.helpline,
      },
    };
  }

  /**
   * End-to-end citizen self-service scheme renewal by Card ID or phone number.
   * Preserves the enrollee's existing Card ID and PLASCHEMA-assigned primary
   * facility, initiates a fresh renewal payment, and extends coverage by 1 year
   * upon confirmation.
   */
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @Post('renew')
  async renew(@Body() body: { query: string; email?: string }) {
    const rawQuery = body?.query?.trim();
    if (!rawQuery || rawQuery.length < 4) {
      throw new BadRequestException('Enter your PLASCHEMA Card ID (e.g. PLAS-2025-880112) or registered phone number.');
    }

    const org = await this.resolvePrimaryOrg();
    if (!org) throw new BadRequestException('PLASCHEMA portal is not initialised yet.');

    const normalizedPhone = normalizePhoneNumber(rawQuery);
    const upperQuery = rawQuery.toUpperCase();

    const contacts = await prisma.contact.findMany({
      where: { organizationId: org.id },
      orderBy: { updatedAt: 'desc' },
      take: 1000,
    });

    const match = contacts.find((c) => {
      const m = (c.metadata as Record<string, any>) || {};
      const policyId = m.policyId ? String(m.policyId).trim().toUpperCase() : '';
      if (policyId && policyId === upperQuery) return true;
      if (normalizedPhone && normalizePhoneNumber(c.phoneNumber) === normalizedPhone) return true;
      return false;
    });

    if (!match) {
      throw new NotFoundException(
        `No existing PLASCHEMA enrolment found for "${rawQuery}". Switch to New Registration if you have not enrolled yet.`,
      );
    }

    const m = (match.metadata as Record<string, any>) || {};
    const planType = String(m.planType || 'Informal Sector (Individual)');
    const assignedFacility = m.facility
      ? String(m.facility)
      : `PLASCHEMA Primary Health Centre (${match.city || m.lga || 'Plateau State'})`;
    const newExpiry = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    // Prepare the contact for a fresh renewal payment term while preserving Card ID & assigned facility.
    await prisma.contact.update({
      where: { id: match.id },
      data: {
        ...(body.email?.trim() ? { email: body.email.trim() } : {}),
        metadata: {
          ...m,
          facility: assignedFacility,
          planType,
          previousExpiresAt: m.expiresAt || null,
          expiresAt: newExpiry,
          paymentStatus: 'PENDING_RENEWAL',
          renewalInitiatedAt: new Date().toISOString(),
        },
      },
    });

    const card = await this.cards.getOrIssueInsuranceCard(org.id, match.id);
    const payment = await this.payments.initiateEnrolmentPayment(org.id, match.id, {
      planType,
      email: body.email?.trim() || match.email || undefined,
    });

    if (payment.ok && 'noPaymentRequired' in payment && payment.noPaymentRequired) {
      const fresh = await prisma.contact.findUnique({ where: { id: match.id } });
      const freshMeta = (fresh?.metadata as Record<string, any>) || {};
      await prisma.contact.update({
        where: { id: match.id },
        data: {
          metadata: {
            ...freshMeta,
            coverStatus: 'ACTIVE',
            enrollmentStatus: 'ENROLLED_ACTIVE',
            paymentStatus: 'NO_PAYMENT_REQUIRED',
            expiresAt: newExpiry,
          },
        },
      });
      return {
        ok: true,
        step: 'ACTIVE_CARD',
        paymentRequired: false,
        assignedFacility,
        card: {
          enrolleeId: card.enrolleeId,
          fullName: card.fullName,
          lga: card.lga,
          planType,
          primaryFacility: assignedFacility,
          coverStatus: 'ACTIVE',
          effectiveFrom: card.effectiveFrom,
          expiresAt: newExpiry,
          helpline: card.helpline,
        },
      };
    }

    if (payment.ok && 'paymentUrl' in payment) {
      return {
        ok: true,
        step: 'PAYMENT_REQUIRED',
        paymentRequired: true,
        assignedFacility,
        payment: {
          provider: payment.provider,
          reference: payment.reference,
          paymentUrl: payment.paymentUrl,
          amountNaira: payment.amountNaira,
          currency: payment.currency,
        },
        card: {
          enrolleeId: card.enrolleeId,
          fullName: card.fullName,
          lga: card.lga,
          planType,
          primaryFacility: assignedFacility,
          coverStatus: 'PENDING',
          effectiveFrom: card.effectiveFrom,
          expiresAt: newExpiry,
          helpline: card.helpline,
        },
      };
    }

    return {
      ok: true,
      step: 'PENDING_PAYMENT',
      paymentRequired: true,
      assignedFacility,
      reason: 'Online payment gateway is being configured. Call 0700-700-1111 with your Card ID to complete renewal.',
      card: {
        enrolleeId: card.enrolleeId,
        fullName: card.fullName,
        lga: card.lga,
        planType,
        primaryFacility: assignedFacility,
        coverStatus: 'PENDING',
        effectiveFrom: card.effectiveFrom,
        expiresAt: newExpiry,
        helpline: card.helpline,
      },
    };
  }
}
