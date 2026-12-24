import { HELPLINE_NUMBERS } from '../helpline';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { prisma, normalizePhoneNumber } from '@ace/database';

export type ProviderServiceType =
  | 'consultation'
  | 'pharmacy'
  | 'lab'
  | 'maternity'
  | 'referral'
  | 'emergency';

export interface CardVerificationResult {
  verified: boolean;
  eligibility: 'ELIGIBLE' | 'EXPIRED' | 'PENDING_PAYMENT' | 'NOT_FOUND';
  verificationCode: string;
  verifiedAt: string;
  serviceType: ProviderServiceType;
  facilityName: string | null;
  reason: string;
  enrollee: {
    contactId: string;
    enrolleeId: string;
    fullName: string;
    phoneMasked: string;
    lga: string | null;
    planType: string;
    primaryFacility: string | null;
    coverStatus: string;
    effectiveFrom: string | null;
    expiresAt: string | null;
    daysRemaining: number | null;
    photoUrl: string | null;
    drugCopayPercent: number;
  } | null;
}

@Injectable()
export class ProviderVerificationService {
  private maskPhone(phone: string | null | undefined): string {
    if (!phone) return '—';
    const clean = phone.replace(/\s+/g, '');
    if (clean.length <= 6) return clean;
    return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
  }

  private generateVerificationCode(): string {
    const d = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const suffix = randomBytes(2).toString('hex').toUpperCase();
    return `VER-${d}-${suffix}`;
  }

  private generateEnrolleeId(): string {
    const year = new Date().getFullYear();
    const num = Math.floor(100000 + Math.random() * 899999);
    return `PLAS-${year}-${num}`;
  }

  /**
   * Returns (and if needed, assigns) an enrollee's digital insurance card record.
   */
  async getOrIssueInsuranceCard(organizationId: string, contactId: string) {
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, organizationId },
    });
    if (!contact) throw new NotFoundException('Enrollee record not found.');

    const meta = (contact.metadata as Record<string, any>) || {};
    let enrolleeId = meta.policyId ? String(meta.policyId) : null;
    let updatedMeta = meta;

    if (!enrolleeId) {
      enrolleeId = this.generateEnrolleeId();
      const now = new Date();
      const defaultExpiry = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      updatedMeta = {
        ...meta,
        policyId: enrolleeId,
        cardIssuedAt: now.toISOString(),
        effectiveFrom: meta.effectiveFrom || now.toISOString().slice(0, 10),
        expiresAt: meta.expiresAt || defaultExpiry,
        coverStatus: meta.coverStatus || (meta.paymentStatus === 'PAID' ? 'ACTIVE' : 'PENDING'),
        enrollmentStatus: meta.enrollmentStatus || 'ENROLLED_ACTIVE',
        planType: meta.planType || 'Informal Sector (Individual)',
      };
      await prisma.contact.update({
        where: { id: contact.id },
        data: { metadata: updatedMeta },
      });
    }

    const expiresAt = updatedMeta.expiresAt ? String(updatedMeta.expiresAt) : null;
    const isExpired = expiresAt ? Date.parse(expiresAt) < Date.now() : false;
    const coverStatus = isExpired
      ? 'EXPIRED'
      : String(updatedMeta.coverStatus || 'ACTIVE').toUpperCase();

    return {
      contactId: contact.id,
      enrolleeId,
      fullName: contact.fullName,
      phoneNumber: contact.phoneNumber,
      lga: contact.city || (updatedMeta.lga ? String(updatedMeta.lga) : null),
      planType: String(updatedMeta.planType || 'Informal Sector (Individual)'),
      primaryFacility: updatedMeta.facility ? String(updatedMeta.facility) : null,
      coverStatus,
      effectiveFrom: updatedMeta.effectiveFrom ? String(updatedMeta.effectiveFrom) : contact.createdAt.toISOString().slice(0, 10),
      expiresAt,
      cardIssuedAt: updatedMeta.cardIssuedAt ? String(updatedMeta.cardIssuedAt) : contact.createdAt.toISOString(),
      photoUrl: updatedMeta.selfieUrl || updatedMeta.photoUrl || null,
      helpline: HELPLINE_NUMBERS,
    };
  }

  /**
   * Verifies an enrollee's insurance card reference (or phone number) for an
   * accredited healthcare facility or pharmacy, and records an audit trail entry.
   */
  async verifyCard(
    organizationId: string,
    verifierName: string,
    input: {
      query: string;
      facilityName?: string;
      serviceType?: ProviderServiceType;
    },
  ): Promise<CardVerificationResult> {
    const rawQuery = input?.query?.trim();
    if (!rawQuery || rawQuery.length < 4) {
      throw new BadRequestException('Enter an Enrollee Card ID (e.g. PLAS-2026-...) or phone number.');
    }

    const serviceType: ProviderServiceType = input.serviceType || 'consultation';
    const facilityName = input.facilityName?.trim() || null;
    const verificationCode = this.generateVerificationCode();
    const verifiedAt = new Date().toISOString();

    const normalizedPhone = normalizePhoneNumber(rawQuery);
    const upperQuery = rawQuery.toUpperCase();

    // Search contacts for exact card reference / policyId, paymentReference, or normalized phone.
    const contacts = await prisma.contact.findMany({
      where: { organizationId },
      orderBy: { updatedAt: 'desc' },
      take: 1000,
    });

    const match = contacts.find((c) => {
      const m = (c.metadata as Record<string, any>) || {};
      const policyId = m.policyId ? String(m.policyId).trim().toUpperCase() : '';
      const cardNo = m.cardNumber ? String(m.cardNumber).trim().toUpperCase() : '';
      const payRef = m.paymentReference ? String(m.paymentReference).trim().toUpperCase() : '';
      if (policyId && policyId === upperQuery) return true;
      if (cardNo && cardNo === upperQuery) return true;
      if (payRef && payRef === upperQuery) return true;
      if (normalizedPhone && normalizePhoneNumber(c.phoneNumber) === normalizedPhone) return true;
      return false;
    });

    if (!match) {
      // Fall back to the high-scale indexed EnrolleeRecord registry (330k+ enrollees).
      const digitsOnly = rawQuery.replace(/\D/g, '');
      const local0 =
        digitsOnly.length === 13 && digitsOnly.startsWith('234')
          ? `0${digitsOnly.slice(3)}`
          : digitsOnly.length === 10 && /^[789]/.test(digitsOnly)
            ? `0${digitsOnly}`
            : digitsOnly;
      const orClauses: any[] = [
        { enrollmentId: { equals: rawQuery, mode: 'insensitive' } },
      ];
      if (local0.length >= 10) {
        orClauses.push({ phoneNumber: local0 });
        orClauses.push({ nin: local0 });
      }

      const reg = await prisma.enrolleeRecord.findFirst({
        where: { organizationId, OR: orClauses },
      });

      if (reg) {
        const regStatus = reg.status.toUpperCase();
        const regEligibility: CardVerificationResult['eligibility'] =
          regStatus === 'ACTIVE'
            ? 'ELIGIBLE'
            : regStatus === 'PENDING'
              ? 'PENDING_PAYMENT'
              : 'EXPIRED';
        const schemeLabel =
          reg.scheme === 'BHCPF'
            ? 'BHCPF'
            : reg.scheme === 'EQUITY'
              ? 'Equity Program'
              : reg.scheme === 'FORMAL'
                ? 'Formal Sector'
                : 'Informal Sector';
        const isFreeScheme = reg.scheme === 'BHCPF' || reg.scheme === 'EQUITY';
        const drugCopayPercent = isFreeScheme ? 0 : 10;
        const regReason =
          regEligibility === 'ELIGIBLE'
            ? serviceType === 'pharmacy'
              ? `Coverage is ACTIVE under ${schemeLabel}. Dispense covered formulary drugs (${drugCopayPercent}% enrollee drug co-payment applies).`
              : `Coverage is ACTIVE under ${schemeLabel}. Proceed with covered care and quote verification code ${verificationCode} on claims.`
            : regEligibility === 'PENDING_PAYMENT'
              ? `Enrolment is currently PENDING (${reg.rawStatus || reg.status}). Do not bill PLASCHEMA until activated.`
              : `Coverage is ${reg.rawStatus || reg.status} under ${schemeLabel}. Direct enrollee to renew via /portal or call 0700-700-1111.`;

        return {
          verified: regEligibility === 'ELIGIBLE',
          eligibility: regEligibility,
          verificationCode,
          verifiedAt,
          serviceType,
          facilityName,
          reason: regReason,
          enrollee: {
            contactId: reg.id,
            enrolleeId: reg.enrollmentId || `REG-${reg.id.slice(0, 8).toUpperCase()}`,
            fullName: reg.fullName,
            phoneMasked: this.maskPhone(reg.phoneNumber || ''),
            lga: reg.lga,
            planType: reg.category ? `${schemeLabel} (${reg.category})` : schemeLabel,
            primaryFacility: reg.facilityName,
            coverStatus: regStatus,
            effectiveFrom: reg.enrolledAt ? reg.enrolledAt.slice(0, 10) : null,
            expiresAt: null,
            daysRemaining: null,
            drugCopayPercent,
            photoUrl: null,
          },
        };
      }

      return {
        verified: false,
        eligibility: 'NOT_FOUND',
        verificationCode,
        verifiedAt,
        serviceType,
        facilityName,
        reason: `No PLASCHEMA enrollee record matched "${rawQuery}". Check the card reference or ask the enrollee to call 0700-700-1111.`,
        enrollee: null,
      };
    }

    const m = (match.metadata as Record<string, any>) || {};
    const enrolleeId = String(m.policyId || m.cardNumber || `PENDING-${match.id.slice(0, 8).toUpperCase()}`);
    const expiresAt = typeof m.expiresAt === 'string' && m.expiresAt ? m.expiresAt : null;
    const expMs = expiresAt ? Date.parse(expiresAt) : NaN;
    const daysRemaining = Number.isFinite(expMs)
      ? Math.ceil((expMs - Date.now()) / (24 * 60 * 60 * 1000))
      : null;

    const rawCover = String(m.coverStatus || m.enrollmentStatus || 'PENDING').toUpperCase();
    const isExpired = daysRemaining !== null && daysRemaining < 0;
    const isActive =
      !isExpired &&
      (rawCover === 'ACTIVE' || rawCover === 'ENROLLED_ACTIVE' || String(m.paymentStatus || '').toUpperCase() === 'PAID');

    const eligibility: CardVerificationResult['eligibility'] = isExpired
      ? 'EXPIRED'
      : isActive
        ? 'ELIGIBLE'
        : 'PENDING_PAYMENT';

    const planType = String(m.planType || 'Informal Sector');
    const isEquityOrBhcpf = /equity|bhcpf|vulnerable/i.test(planType);
    const drugCopayPercent = isEquityOrBhcpf ? 0 : 10;

    const reason =
      eligibility === 'ELIGIBLE'
        ? serviceType === 'pharmacy'
          ? `Coverage is ACTIVE. Dispense covered drugs under ${planType} (${drugCopayPercent}% enrollee drug co-payment applies).`
          : `Coverage is ACTIVE under ${planType}. Proceed with covered care and quote verification code ${verificationCode} on claims.`
        : eligibility === 'EXPIRED'
          ? `Coverage EXPIRED on ${expiresAt}. Direct enrollee to renew via WhatsApp, the self-service portal (/portal), or 0700-700-1111.`
          : `Enrolment is still PENDING payment or activation. Do not bill PLASCHEMA until coverage is active.`;

    // Persist verification log on the enrollee record for audit & claim reconciliation.
    const prevLog = Array.isArray(m.providerVerifications) ? m.providerVerifications : [];
    const logEntry = {
      verificationCode,
      verifiedAt,
      serviceType,
      facilityName: facilityName || 'Accredited Provider Desk',
      verifierName,
      eligibility,
      enrolleeId,
    };

    await prisma.contact.update({
      where: { id: match.id },
      data: {
        metadata: {
          ...m,
          lastVerifiedAt: verifiedAt,
          lastVerificationCode: verificationCode,
          providerVerifications: [logEntry, ...prevLog].slice(0, 30),
        },
      },
    });

    await prisma.note
      .create({
        data: {
          contactId: match.id,
          content: `[Provider Verification ${verificationCode}] ${eligibility} at ${facilityName || 'Provider Desk'} (${serviceType}) by ${verifierName}.`,
        },
      })
      .catch(() => {});

    return {
      verified: eligibility === 'ELIGIBLE',
      eligibility,
      verificationCode,
      verifiedAt,
      serviceType,
      facilityName,
      reason,
      enrollee: {
        contactId: match.id,
        enrolleeId,
        fullName: match.fullName,
        phoneMasked: this.maskPhone(match.phoneNumber),
        lga: match.city || (m.lga ? String(m.lga) : null),
        planType,
        primaryFacility: m.facility ? String(m.facility) : null,
        coverStatus: isExpired ? 'EXPIRED' : isActive ? 'ACTIVE' : 'PENDING',
        effectiveFrom: m.effectiveFrom ? String(m.effectiveFrom) : null,
        expiresAt,
        daysRemaining,
        photoUrl: m.selfieUrl || m.photoUrl || null,
        drugCopayPercent,
      },
    };
  }

  /**
   * Lists recent provider/pharmacy card verification checks across the agency,
   * or scoped to a single accredited facility when a PROVIDER account queries.
   */
  async listRecentVerifications(organizationId: string, facilityFilter?: string) {
    const contacts = await prisma.contact.findMany({
      where: { organizationId },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });

    const normalizedFilter = facilityFilter?.trim().toLowerCase() || null;

    const entries: Array<{
      verificationCode: string;
      verifiedAt: string;
      serviceType: string;
      facilityName: string;
      verifierName: string;
      eligibility: string;
      enrolleeId: string;
      enrolleeName: string;
      planType: string;
    }> = [];

    for (const c of contacts) {
      const m = (c.metadata as Record<string, any>) || {};
      const list = Array.isArray(m.providerVerifications) ? m.providerVerifications : [];
      for (const item of list) {
        const fac = String(item.facilityName || 'Provider Desk');
        if (normalizedFilter && fac.trim().toLowerCase() !== normalizedFilter) {
          continue;
        }
        entries.push({
          verificationCode: String(item.verificationCode || ''),
          verifiedAt: String(item.verifiedAt || c.updatedAt.toISOString()),
          serviceType: String(item.serviceType || 'consultation'),
          facilityName: fac,
          verifierName: String(item.verifierName || 'Officer'),
          eligibility: String(item.eligibility || 'ELIGIBLE'),
          enrolleeId: String(item.enrolleeId || m.policyId || '—'),
          enrolleeName: c.fullName,
          planType: String(m.planType || 'Informal Sector'),
        });
      }
    }

    entries.sort((a, b) => Date.parse(b.verifiedAt) - Date.parse(a.verifiedAt));
    const recent = entries.slice(0, 50);

    const todayStr = new Date().toISOString().slice(0, 10);
    const todayEntries = entries.filter((e) => e.verifiedAt.startsWith(todayStr));

    return {
      summary: {
        totalToday: todayEntries.length,
        eligibleToday: todayEntries.filter((e) => e.eligibility === 'ELIGIBLE').length,
        rejectedToday: todayEntries.filter((e) => e.eligibility !== 'ELIGIBLE').length,
        pharmacyToday: todayEntries.filter((e) => e.serviceType === 'pharmacy').length,
        totalAllTime: entries.length,
      },
      verifications: recent,
    };
  }
}
