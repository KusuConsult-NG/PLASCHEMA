import { HELPLINE_NUMBERS } from '../helpline';
import { BadRequestException, Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { prisma } from '@ace/database';
import { AuthUser } from '@ace/shared-types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { emailProviderProblem, resolveEmailProvider, sendTransactionalEmail } from '../common/mailer';
import { TermiiService, prepareTermiiSmsText, toTermiiPhone } from './termii.service';

@Controller('api/messaging/termii')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TermiiController {
  constructor(private readonly termii: TermiiService) {}

  /**
   * Read-only Termii wallet balance, approved Sender IDs, and WhatsApp device status.
   */
  @Get('status')
  @Roles('OWNER', 'ADMIN')
  async status() {
    const termiiStatus = await this.termii.getStatus();
    const emailProvider = resolveEmailProvider();
    return {
      ...termiiStatus,
      emailConfigured: Boolean(emailProvider),
      emailProvider: emailProvider?.id ?? null,
      emailProblem: emailProvider ? null : emailProviderProblem(),
    };
  }

  private buildEnrolleeWhere(
    organizationId: string,
    body: {
      scheme?: string;
      lga?: string;
      ward?: string;
      facility?: string;
      status?: string;
      entityType?: string;
      category?: string;
      gender?: string;
    },
  ): Record<string, unknown> | null {
    const hasFilter = Boolean(
      body?.scheme ||
        body?.lga ||
        body?.ward ||
        body?.facility ||
        body?.status ||
        body?.entityType ||
        body?.category ||
        body?.gender,
    );
    if (!hasFilter) return null;
    const where: Record<string, unknown> = {
      organizationId,
      phoneNumber: { not: null },
    };
    if (body.scheme?.trim()) where.scheme = body.scheme.trim().toUpperCase();
    if (body.lga?.trim()) where.lga = { contains: body.lga.trim(), mode: 'insensitive' };
    if (body.ward?.trim()) where.ward = { contains: body.ward.trim(), mode: 'insensitive' };
    if (body.facility?.trim()) where.facilityName = { contains: body.facility.trim(), mode: 'insensitive' };
    if (body.status?.trim()) where.status = body.status.trim().toUpperCase();
    if (body.entityType?.trim()) where.entityType = { equals: body.entityType.trim(), mode: 'insensitive' };
    if (body.category?.trim()) where.category = { contains: body.category.trim(), mode: 'insensitive' };
    if (body.gender?.trim()) where.gender = { equals: body.gender.trim(), mode: 'insensitive' };
    return where;
  }

  /**
   * Send Bulk SMS via Termii (`POST /api/sms/send/bulk`) to either an explicit list of
   * recipient numbers OR filtered PLASCHEMA enrollees (by scheme / facility / LGA / ward / status / category / gender).
   * Supports `dryRun: true` to preview recipient count, invalid phones, GSM-7 special
   * character normalizations, and estimated SMS segments before spending credits.
   */
  @Post('sms/bulk')
  @Roles('OWNER', 'ADMIN')
  async sendBulkSms(
    @Req() req: { user: AuthUser },
    @Body()
    body: {
      message?: string;
      recipients?: string[];
      scheme?: string;
      lga?: string;
      ward?: string;
      facility?: string;
      status?: string;
      entityType?: string;
      category?: string;
      gender?: string;
      limit?: number;
      from?: string;
      channel?: 'dnd' | 'generic';
      preserveUnicode?: boolean;
      dryRun?: boolean;
    },
  ) {
    const message = String(body?.message ?? '').trim();
    if (!message) {
      throw new BadRequestException('message is required');
    }

    let rawRecipients: string[] = [];
    if (Array.isArray(body?.recipients) && body.recipients.length > 0) {
      rawRecipients = body.recipients.map((r) => String(r));
    } else {
      const where = this.buildEnrolleeWhere(req.user.organizationId, body || {});
      if (!where) {
        throw new BadRequestException(
          'Provide either recipients[] or at least one enrollee filter (scheme, facility, lga, ward, status, entityType, category, gender).',
        );
      }
      const take = Math.min(Math.max(1, Number(body.limit) || 1000), 10_000);
      const rows = await prisma.enrolleeRecord.findMany({
        where,
        select: { phoneNumber: true },
        take,
      });
      rawRecipients = rows.map((r) => r.phoneNumber || '');
    }

    if (body?.dryRun) {
      const prepared = prepareTermiiSmsText(message, {
        preserveUnicode: body.preserveUnicode,
      });
      const valid = new Set<string>();
      let skippedInvalid = 0;
      for (const r of rawRecipients) {
        const norm = toTermiiPhone(r);
        if (!norm) skippedInvalid++;
        else valid.add(norm);
      }
      return {
        dryRun: true,
        totalRequested: rawRecipients.length,
        validUniqueRecipients: valid.size,
        skippedInvalid,
        preparedText: prepared.text,
        encoding: prepared.type,
        replacedChars: prepared.replacedChars,
        estimatedSegmentsPerRecipient: prepared.estimatedSegments,
        totalEstimatedSegments: valid.size * prepared.estimatedSegments,
      };
    }

    return this.termii.sendBulkSms({
      to: rawRecipients,
      message,
      from: body.from,
      channel: body.channel,
      preserveUnicode: body.preserveUnicode,
    });
  }

  /**
   * Send a Meta-approved WhatsApp Template message via Termii (`POST /api/send/template`).
   */
  @Post('whatsapp/template')
  @Roles('OWNER', 'ADMIN')
  async sendWhatsAppTemplate(
    @Body()
    body: {
      to?: string;
      templateId?: string;
      data?: Record<string, string | number>;
      deviceId?: string;
      mediaUrl?: string;
      mediaCaption?: string;
    },
  ) {
    if (!body?.to?.trim()) throw new BadRequestException('to phone number is required');
    if (!body?.templateId?.trim()) throw new BadRequestException('templateId is required');
    return this.termii.sendWhatsAppTemplate({
      to: body.to,
      templateId: body.templateId,
      data: body.data || {},
      deviceId: body.deviceId,
      mediaUrl: body.mediaUrl,
      mediaCaption: body.mediaCaption,
    });
  }

  /**
   * Send Bulk WhatsApp messages via Termii (either Meta-approved Template API
   * `/api/send/template` when `templateId` is provided, or direct `channel: "whatsapp"`).
   */
  @Post('whatsapp/bulk')
  @Roles('OWNER', 'ADMIN')
  async sendBulkWhatsApp(
    @Req() req: { user: AuthUser },
    @Body()
    body: {
      message?: string;
      templateId?: string;
      templateData?: Record<string, string | number>;
      deviceId?: string;
      mediaUrl?: string;
      mediaCaption?: string;
      recipients?: string[];
      scheme?: string;
      lga?: string;
      ward?: string;
      facility?: string;
      status?: string;
      entityType?: string;
      category?: string;
      gender?: string;
      limit?: number;
      dryRun?: boolean;
    },
  ) {
    const useTemplate = Boolean(body?.templateId?.trim());
    const message = String(body?.message ?? '').trim();
    if (!useTemplate && !message) {
      throw new BadRequestException('Provide either message or templateId for WhatsApp.');
    }

    let rawRecipients: string[] = [];
    if (Array.isArray(body?.recipients) && body.recipients.length > 0) {
      rawRecipients = body.recipients.map((r) => String(r));
    } else {
      const where = this.buildEnrolleeWhere(req.user.organizationId, body || {});
      if (!where) {
        throw new BadRequestException(
          'Provide recipients[] or an enrollee filter (scheme, facility, lga, ward, status, entityType, category, gender).',
        );
      }
      const take = Math.min(Math.max(1, Number(body.limit) || 500), 5_000);
      const rows = await prisma.enrolleeRecord.findMany({ where, select: { phoneNumber: true }, take });
      rawRecipients = rows.map((r) => r.phoneNumber || '');
    }

    const uniquePhones: string[] = [];
    const seen = new Set<string>();
    let skippedInvalid = 0;
    for (const r of rawRecipients) {
      const norm = toTermiiPhone(r);
      if (!norm) {
        skippedInvalid++;
      } else if (!seen.has(norm)) {
        seen.add(norm);
        uniquePhones.push(norm);
      }
    }

    if (body?.dryRun) {
      return {
        dryRun: true,
        mode: useTemplate ? 'template' : 'text',
        totalRequested: rawRecipients.length,
        validUniqueRecipients: uniquePhones.length,
        skippedInvalid,
      };
    }

    let totalSent = 0;
    const messageIds: string[] = [];
    const errors: string[] = [];
    for (const phone of uniquePhones) {
      const res = useTemplate
        ? await this.termii.sendWhatsAppTemplate({
            to: phone,
            templateId: body.templateId!.trim(),
            data: body.templateData || {},
            deviceId: body.deviceId,
            mediaUrl: body.mediaUrl,
            mediaCaption: body.mediaCaption,
          })
        : await this.termii.sendWhatsAppText({
            to: phone,
            message,
            mediaUrl: body.mediaUrl,
            mediaCaption: body.mediaCaption,
          });
      if (res.ok) {
        totalSent++;
        if (res.messageId) messageIds.push(res.messageId);
      } else if (errors.length < 15) {
        errors.push(`${phone}: ${res.error || 'failed'}`);
      }
    }

    return {
      ok: totalSent > 0 && errors.length === 0,
      mode: useTemplate ? 'template' : 'text',
      totalRequested: rawRecipients.length,
      totalSent,
      failedCount: uniquePhones.length - totalSent,
      skippedInvalid,
      messageIds,
      errors,
    };
  }

  /**
   * Send Bulk Email to explicit email addresses or organization contacts with email addresses.
   */
  @Post('email/bulk')
  @Roles('OWNER', 'ADMIN')
  async sendBulkEmail(
    @Req() req: { user: AuthUser },
    @Body()
    body: {
      subject?: string;
      message?: string;
      recipients?: string[];
      useAllContacts?: boolean;
      limit?: number;
      dryRun?: boolean;
    },
  ) {
    const subject = String(body?.subject ?? '').trim();
    const message = String(body?.message ?? '').trim();
    if (!subject) throw new BadRequestException('subject is required');
    if (!message) throw new BadRequestException('message is required');

    let rawEmails: string[] = [];
    if (Array.isArray(body?.recipients) && body.recipients.length > 0) {
      rawEmails = body.recipients.map((e) => String(e));
    } else if (body?.useAllContacts) {
      const take = Math.min(Math.max(1, Number(body.limit) || 500), 2_000);
      const rows = await prisma.contact.findMany({
        where: { organizationId: req.user.organizationId, email: { not: null } },
        select: { email: true },
        take,
      });
      rawEmails = rows.map((r) => r.email || '');
    } else {
      throw new BadRequestException('Provide recipients[] or set useAllContacts=true.');
    }

    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const uniqueEmails: string[] = [];
    const seen = new Set<string>();
    let skippedInvalid = 0;
    for (const raw of rawEmails) {
      const norm = raw.trim().toLowerCase();
      if (!emailRe.test(norm)) {
        skippedInvalid++;
      } else if (!seen.has(norm)) {
        seen.add(norm);
        uniqueEmails.push(norm);
      }
    }

    if (body?.dryRun) {
      const provider = resolveEmailProvider();
      return {
        dryRun: true,
        emailConfigured: Boolean(provider),
        emailProvider: provider?.id ?? null,
        totalRequested: rawEmails.length,
        validUniqueRecipients: uniqueEmails.length,
        skippedInvalid,
      };
    }

    const provider = resolveEmailProvider();
    if (!provider) {
      return {
        ok: false,
        totalRequested: rawEmails.length,
        totalSent: 0,
        failedCount: uniqueEmails.length,
        skippedInvalid,
        errors: [emailProviderProblem() ?? 'No email provider configured (set RESEND_API_KEY, BREVO_API_KEY, SENDGRID_API_KEY, POSTMARK_SERVER_TOKEN, or MAILGUN_API_KEY).'],
      };
    }

    const safeHtml = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #0f172a; max-width: 600px;">${message
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>')}<hr style="margin-top:24px;border:none;border-top:1px solid #e2e8f0;"/><p style="font-size:12px;color:#64748b;">Plateau State Contributory Healthcare Management Agency (PLASCHEMA) &middot; Helpline: ${HELPLINE_NUMBERS}</p></div>`;

    let totalSent = 0;
    const errors: string[] = [];
    for (const to of uniqueEmails) {
      const res = await sendTransactionalEmail({ to, subject, html: safeHtml });
      if (res.ok) {
        totalSent++;
      } else if (errors.length < 15) {
        errors.push(`${to}: ${res.error || 'failed'}`);
      }
    }

    return {
      ok: totalSent > 0 && errors.length === 0,
      emailProvider: provider.id,
      totalRequested: rawEmails.length,
      totalSent,
      failedCount: uniqueEmails.length - totalSent,
      skippedInvalid,
      errors,
    };
  }
}
