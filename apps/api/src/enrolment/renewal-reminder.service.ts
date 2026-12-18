import { Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { prisma, outboundContactHoursFrom, mayContactNow, withWhatsAppCredentials } from '@ace/database';
import { WhatsAppCloudClient } from '@ace/whatsapp-sdk';
import { AceLogger } from '../config/logger';
import { TermiiService } from '../messaging/termii.service';

const log = new AceLogger('RenewalReminderService');

const REMINDER_STAGES = [
  { days: 7, key: '7d' },
  { days: 14, key: '14d' },
  { days: 30, key: '30d' },
] as const;

export interface EnrolmentListItem {
  contactId: string;
  fullName: string;
  title: string | null;
  gender: string | null;
  maritalStatus: string | null;
  dateOfBirth: string | null;
  phoneNumber: string;
  email: string | null;
  lga: string | null;
  stateOfResidence: string | null;
  lgaOfResidence: string | null;
  residentialAddress: string | null;
  planType: string;
  hmo: string | null;
  primaryFacility: string | null;
  idType: string | null;
  idNumber: string | null;
  photoUrl: string | null;
  idDocumentUrl: string | null;
  bloodGroup: string | null;
  genotype: string | null;
  nextOfKin: {
    firstName?: string;
    middleName?: string;
    lastName?: string;
    phoneNumber?: string;
    relationship?: string;
  } | null;
  enrolleeId: string | null;
  enrollmentStatus: string;
  coverStatus: string;
  paymentStatus: string;
  expiresAt: string | null;
  daysToExpiry: number | null;
  lastRenewalReminderAt: string | null;
  renewalRemindersSent: number;
  updatedAt: string;
}

@Injectable()
export class RenewalReminderService implements OnModuleInit, OnModuleDestroy {
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    // Check every 6 hours for enrollees approaching coverage expiration.
    this.pollTimer = setInterval(
      () => {
        this.sweepAllOrganizations().catch((err) =>
          log.error('Renewal reminder sweep failed', err),
        );
      },
      6 * 60 * 60 * 1000,
    );
  }

  onModuleDestroy() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async listEnrolmentsAndRenewals(
    organizationId: string,
    filters?: {
      tab?: string;
      search?: string;
      scheme?: string;
      status?: string;
      page?: number;
      limit?: number;
    },
  ) {
    const [contacts, regGroups] = await Promise.all([
      prisma.contact.findMany({
        where: { organizationId },
        orderBy: { updatedAt: 'desc' },
        take: 500,
      }),
      prisma.enrolleeRecord
        .groupBy({
          by: ['scheme', 'status'],
          where: { organizationId },
          _count: { _all: true },
        })
        .catch(() => []),
    ]);

    let registryTotal = 0;
    let registryActive = 0;
    let registryPending = 0;
    let registryInactive = 0;
    const byScheme: Record<string, number> = { FORMAL: 0, BHCPF: 0, EQUITY: 0, INFORMAL: 0 };
    for (const g of regGroups) {
      const cnt = g._count._all;
      registryTotal += cnt;
      byScheme[g.scheme] = (byScheme[g.scheme] || 0) + cnt;
      if (g.status === 'ACTIVE') registryActive += cnt;
      else if (g.status === 'PENDING') registryPending += cnt;
      else registryInactive += cnt;
    }

    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    const all: EnrolmentListItem[] = contacts
      .map((c): EnrolmentListItem | null => {
        const m = (c.metadata as Record<string, any>) || {};
        const hasEnrolment =
          Boolean(m.enrollmentStatus) ||
          Boolean(m.policyId) ||
          Boolean(m.planType) ||
          Boolean(m.expiresAt) ||
          Boolean(m.coverStatus);
        if (!hasEnrolment) return null;

        const expiresAt = typeof m.expiresAt === 'string' && m.expiresAt ? m.expiresAt : null;
        const expiresMs = expiresAt ? Date.parse(expiresAt) : NaN;
        const daysToExpiry = Number.isFinite(expiresMs) ? Math.ceil((expiresMs - nowMs) / dayMs) : null;

        const rawStatus = String(m.enrollmentStatus || m.coverStatus || 'PENDING').toUpperCase();
        const coverStatus =
          daysToExpiry !== null && daysToExpiry < 0
            ? 'EXPIRED'
            : String(m.coverStatus || (rawStatus.includes('ACTIVE') ? 'ACTIVE' : 'PENDING')).toUpperCase();

        return {
          contactId: c.id,
          fullName: c.fullName,
          title: m.title ? String(m.title) : null,
          gender: m.gender ? String(m.gender) : null,
          maritalStatus: m.maritalStatus ? String(m.maritalStatus) : null,
          dateOfBirth: m.dateOfBirth ? String(m.dateOfBirth) : null,
          phoneNumber: c.phoneNumber,
          email: c.email,
          lga: c.city || (m.lga ? String(m.lga) : null),
          stateOfResidence: m.stateOfResidence ? String(m.stateOfResidence) : c.state || 'Plateau',
          lgaOfResidence: m.lgaOfResidence ? String(m.lgaOfResidence) : c.city || null,
          residentialAddress: m.residentialAddress ? String(m.residentialAddress) : c.address || null,
          planType: String(m.planType || 'Informal Sector'),
          hmo: m.hmo ? String(m.hmo) : 'PLASCHEMA',
          primaryFacility: m.facility ? String(m.facility) : null,
          idType: m.idType ? String(m.idType) : null,
          idNumber: m.idNumber ? String(m.idNumber) : null,
          photoUrl: m.photoUrl || m.selfieUrl || null,
          idDocumentUrl: m.idDocumentUrl || null,
          bloodGroup: m.bloodGroup ? String(m.bloodGroup) : null,
          genotype: m.genotype ? String(m.genotype) : null,
          nextOfKin: m.nextOfKin && typeof m.nextOfKin === 'object' ? m.nextOfKin : null,
          enrolleeId: m.policyId ? String(m.policyId) : null,
          enrollmentStatus: rawStatus,
          coverStatus,
          paymentStatus: String(m.paymentStatus || 'UNPAID').toUpperCase(),
          expiresAt,
          daysToExpiry,
          lastRenewalReminderAt: m.lastRenewalReminderAt ? String(m.lastRenewalReminderAt) : null,
          renewalRemindersSent: Number(m.renewalRemindersSent ?? 0),
          updatedAt: c.updatedAt.toISOString(),
        };
      })
      .filter((x): x is EnrolmentListItem => x !== null);

    const activeCount = all.filter((e) => e.coverStatus === 'ACTIVE' || e.enrollmentStatus === 'ENROLLED_ACTIVE').length;
    const pendingCount = all.filter((e) => e.coverStatus === 'PENDING' || e.enrollmentStatus.includes('PENDING')).length;
    const expiringSoonCount = all.filter((e) => e.daysToExpiry !== null && e.daysToExpiry >= 0 && e.daysToExpiry <= 30).length;
    const expiredCount = all.filter((e) => e.daysToExpiry !== null && e.daysToExpiry < 0).length;
    const remindersSentCount = all.reduce((sum, e) => sum + (e.renewalRemindersSent || 0), 0);

    const eligibleForCompliance = expiringSoonCount + expiredCount + activeCount;
    const renewalComplianceRate =
      eligibleForCompliance > 0 && (expiredCount > 0 || expiringSoonCount > 0)
        ? Math.round(((eligibleForCompliance - expiredCount) / eligibleForCompliance) * 100)
        : null;

    const q = filters?.search?.trim();
    const qLower = q?.toLowerCase();
    const tab = filters?.tab?.toLowerCase();

    // High-scale paginated registry view (330k+ enrollees)
    if (tab === 'registry') {
      const page = Math.max(1, Number(filters?.page || 1));
      const limit = Math.min(100, Math.max(10, Number(filters?.limit || 50)));
      const where: any = { organizationId };
      if (filters?.scheme && filters.scheme !== 'ALL') {
        where.scheme = filters.scheme.toUpperCase();
      }
      if (filters?.status && filters.status !== 'ALL') {
        where.status = filters.status.toUpperCase();
      }
      if (q) {
        where.OR = [
          { enrollmentId: { contains: q, mode: 'insensitive' } },
          { fullName: { contains: q, mode: 'insensitive' } },
          { phoneNumber: { contains: q } },
          { nin: { contains: q } },
          { facilityName: { contains: q, mode: 'insensitive' } },
          { lga: { contains: q, mode: 'insensitive' } },
        ];
      }

      const [rows, totalMatching] = await Promise.all([
        prisma.enrolleeRecord.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
        prisma.enrolleeRecord.count({ where }),
      ]);

      return {
        summary: {
          totalEnrollees: all.length + registryTotal,
          activeCount: activeCount + registryActive,
          pendingCount: pendingCount + registryPending,
          expiringSoonCount,
          expiredCount: expiredCount + registryInactive,
          remindersSentCount,
          renewalComplianceRate,
          registryTotal,
          byScheme,
        },
        pagination: {
          page,
          limit,
          total: totalMatching,
          totalPages: Math.max(1, Math.ceil(totalMatching / limit)),
        },
        enrolments: rows.map((r) => ({
          contactId: r.id,
          isRegistryRecord: true,
          fullName: r.fullName,
          title: r.title,
          gender: r.gender,
          maritalStatus: r.maritalStatus,
          dateOfBirth: r.dateOfBirth,
          phoneNumber: r.phoneNumber || '—',
          email: null,
          lga: r.lga,
          stateOfResidence: 'Plateau',
          lgaOfResidence: r.lga,
          residentialAddress: r.address,
          planType: r.category ? `${r.scheme} · ${r.category}` : r.scheme,
          scheme: r.scheme,
          hmo: r.hmo,
          primaryFacility: r.facilityName,
          idType: r.nin ? 'National Identity Number' : null,
          idNumber: r.nin,
          photoUrl: null,
          idDocumentUrl: null,
          bloodGroup: r.bloodGroup,
          genotype: r.genotype,
          nextOfKin: null,
          enrolleeId: r.enrollmentId,
          enrollmentStatus: r.status,
          coverStatus: r.status,
          paymentStatus: r.status === 'ACTIVE' ? 'PAID' : 'UNPAID',
          expiresAt: null,
          daysToExpiry: null,
          lastRenewalReminderAt: null,
          renewalRemindersSent: 0,
          updatedAt: r.updatedAt.toISOString(),
        })),
      };
    }

    const enrolments = all.filter((e) => {
      if (tab === 'renewals') {
        if (e.daysToExpiry === null || e.daysToExpiry > 30) return false;
      }
      if (qLower) {
        const hay = `${e.fullName} ${e.phoneNumber} ${e.enrolleeId ?? ''} ${e.planType} ${e.lga ?? ''}`.toLowerCase();
        if (!hay.includes(qLower)) return false;
      }
      return true;
    });

    return {
      summary: {
        totalEnrollees: all.length + registryTotal,
        activeCount: activeCount + registryActive,
        pendingCount: pendingCount + registryPending,
        expiringSoonCount,
        expiredCount: expiredCount + registryInactive,
        remindersSentCount,
        renewalComplianceRate,
        registryTotal,
        byScheme,
      },
      enrolments,
    };
  }

  /**
   * Sends a renewal reminder to a single enrollee via WhatsApp (when configured)
   * and records the delivery attempt on their contact record.
   */
  async sendRenewalReminder(
    organizationId: string,
    contactId: string,
    opts?: { stageKey?: string },
  ): Promise<{ ok: true; channel: 'whatsapp' | 'sms' | 'logged'; sentAt: string; message: string }> {
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, organizationId },
    });
    if (!contact) throw new NotFoundException('Enrollee record not found.');

    const meta = (contact.metadata as Record<string, any>) || {};
    const expiresAt = meta.expiresAt ? String(meta.expiresAt) : 'soon';
    const planType = String(meta.planType || 'PLASCHEMA Contributory Healthcare Plan');
    const portalUrl = (process.env.WEB_URL || process.env.FRONTEND_URL || '').replace(/\/+$/, '');
    const renewHint = portalUrl
      ? `Renew online at ${portalUrl}/portal or reply RENEW here.`
      : 'Reply RENEW here or call 0700-700-1111 to renew your coverage.';

    const message =
      `Hello ${contact.fullName}, your ${planType} coverage with PLASCHEMA expires on ${expiresAt}. ` +
      `${renewHint} Keep your healthcare access uninterrupted.`;

    let channel: 'whatsapp' | 'sms' | 'logged' = 'logged';
    try {
      const rawConfig = await prisma.whatsAppConfig.findFirst({ where: { organizationId } });
      const config = rawConfig ? withWhatsAppCredentials(rawConfig) : null;
      const to = contact.phoneNumber.replace(/[^0-9]/g, '');
      if (config?.phoneNumberId && config?.accessToken && to) {
        const client = new WhatsAppCloudClient({
          phoneNumberId: config.phoneNumberId,
          accessToken: config.accessToken,
          verifyToken: config.webhookVerifyToken ?? '',
        });
        await client.sendTextMessage(to, message);
        channel = 'whatsapp';
      }
    } catch (err) {
      log.warn('renewal_reminder_whatsapp_failed', {
        organizationId,
        contactId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    if (channel === 'logged' && contact.phoneNumber) {
      const termii = new TermiiService();
      if (termii.isConfigured()) {
        const smsRes = await termii.sendSms({
          to: contact.phoneNumber,
          message,
          channel: 'dnd',
        });
        if (smsRes.ok) {
          channel = 'sms';
        }
      }
    }

    const sentAt = new Date().toISOString();
    const prevCount = Number(meta.renewalRemindersSent ?? 0);
    await prisma.contact.update({
      where: { id: contact.id },
      data: {
        metadata: {
          ...meta,
          lastRenewalReminderAt: sentAt,
          renewalRemindersSent: prevCount + 1,
          ...(opts?.stageKey ? { lastRenewalReminderStage: opts.stageKey } : {}),
        },
      },
    });

    await prisma.note
      .create({
        data: {
          contactId: contact.id,
          content: `Renewal reminder (${channel}) issued for expiry ${expiresAt}.`,
        },
      })
      .catch(() => {});

    return { ok: true, channel, sentAt, message };
  }

  /**
   * Scans an organization's enrollees whose coverage expires in 30, 14, or 7 days
   * and dispatches any due reminders without duplicating the same stage.
   */
  async sweepOrganization(organizationId: string): Promise<{ checked: number; sent: number }> {
    const hours = await outboundContactHoursFrom(prisma, organizationId);
    if (!mayContactNow(hours)) {
      return { checked: 0, sent: 0 };
    }

    const { enrolments } = await this.listEnrolmentsAndRenewals(organizationId, { tab: 'renewals' });
    let sent = 0;

    for (const item of enrolments) {
      if (item.daysToExpiry === null || item.daysToExpiry < 0) continue;
      const stage = REMINDER_STAGES.find((s) => item.daysToExpiry! <= s.days);
      if (!stage) continue;

      const contact = await prisma.contact.findUnique({ where: { id: item.contactId } });
      const meta = (contact?.metadata as Record<string, any>) || {};
      if (meta.lastRenewalReminderStage === stage.key) continue;

      await this.sendRenewalReminder(organizationId, item.contactId, { stageKey: stage.key });
      sent++;
    }

    return { checked: enrolments.length, sent };
  }

  async sweepAllOrganizations(): Promise<{ organizations: number; sent: number }> {
    const orgs = await prisma.organization.findMany({ select: { id: true } });
    let sent = 0;
    for (const org of orgs) {
      const res = await this.sweepOrganization(org.id);
      sent += res.sent;
    }
    return { organizations: orgs.length, sent };
  }

  /**
   * Assigns or updates an enrollee's PLASCHEMA-designated primary healthcare facility.
   */
  async assignPrimaryFacility(
    organizationId: string,
    contactId: string,
    facilityName: string,
    assignedBy: string,
  ) {
    const clean = facilityName?.trim();
    if (!clean || clean.length < 2) {
      throw new NotFoundException('Select an accredited facility to assign.');
    }
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, organizationId },
    });
    if (!contact) throw new NotFoundException('Enrollee record not found.');

    const meta = (contact.metadata as Record<string, any>) || {};
    const assignedAt = new Date().toISOString();
    await prisma.contact.update({
      where: { id: contact.id },
      data: {
        metadata: {
          ...meta,
          facility: clean,
          facilityAssignedBy: assignedBy,
          facilityAssignedAt: assignedAt,
        },
      },
    });

    await prisma.note
      .create({
        data: {
          contactId: contact.id,
          content: `Primary facility assigned by PLASCHEMA (${assignedBy}): ${clean}.`,
        },
      })
      .catch(() => {});

    return { ok: true, contactId: contact.id, primaryFacility: clean, assignedAt };
  }

  /**
   * Admin enrolment review decision: APPROVE, ALLOW_UPDATE, or DECLINE.
   */
  async reviewEnrolment(
    organizationId: string,
    contactId: string,
    decision: 'APPROVE' | 'ALLOW_UPDATE' | 'DECLINE',
    reviewedBy: string,
    note?: string,
  ) {
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, organizationId },
    });
    if (!contact) throw new NotFoundException('Enrollee record not found.');

    const meta = (contact.metadata as Record<string, any>) || {};
    const reviewedAt = new Date().toISOString();
    const enrollmentStatus =
      decision === 'APPROVE'
        ? 'ENROLLED_ACTIVE'
        : decision === 'ALLOW_UPDATE'
          ? 'UPDATE_REQUIRED'
          : 'DECLINED';
    const coverStatus =
      decision === 'APPROVE' ? 'ACTIVE' : decision === 'DECLINE' ? 'DECLINED' : 'PENDING';

    await prisma.contact.update({
      where: { id: contact.id },
      data: {
        metadata: {
          ...meta,
          enrollmentStatus,
          coverStatus,
          reviewedBy,
          reviewedAt,
          ...(note?.trim() ? { reviewNote: note.trim() } : {}),
        },
      },
    });

    await prisma.note
      .create({
        data: {
          contactId: contact.id,
          content: `Enrolment review (${decision}) by ${reviewedBy}${note?.trim() ? `: ${note.trim()}` : '.'}`,
        },
      })
      .catch(() => {});

    return { ok: true, contactId: contact.id, decision, enrollmentStatus, coverStatus, reviewedAt };
  }
}
