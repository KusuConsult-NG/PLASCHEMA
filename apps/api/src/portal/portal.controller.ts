import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  prisma,
  PLATEAU_LGAS,
  resolveLga,
  normalizePhoneNumber,
  ensureContactForPhone,
  callbackReference,
  createTicketWithUniqueNumber,
  newReference,
} from '@ace/database';

/**
 * Citizen Web Self-Service Portal public endpoints.
 *
 * Strictly non-PII on every GET endpoint: never returns enrollee names, phone
 * numbers, emails, or private notes. Rate-limited to prevent abuse.
 */
@Controller('api/public/portal')
export class PortalController {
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
      helpline: '0700-700-1111',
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
    const dueAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const cb = await prisma.callbackRequest.create({
      data: {
        organizationId: org.id,
        contactId: contact.id,
        phoneNumber: phone,
        reference: ref,
        reason: `[Web Portal · ${body.requestType}] ${body.planType ? `${body.planType} — ` : ''}${details}`,
        promisedText: 'A PLASCHEMA desk officer will call you back shortly.',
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
          ? 'Your request has been received. A PLASCHEMA desk officer will contact you to complete your onboarding or renewal.'
          : 'Your enquiry has been logged. A PLASCHEMA desk officer will follow up with you shortly.',
    };
  }
}
