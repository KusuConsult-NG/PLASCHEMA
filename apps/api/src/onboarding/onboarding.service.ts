import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { SELFIE_MAX_UPLOAD_ATTEMPTS, createSelfieRequest, hashSelfieToken, prisma, selfieUploadUrl, sealUploadUrl, openUploadUrl, verifySelfieLinkSignature, withWhatsAppCredentials, phoneNumberVariants } from '@ace/database';
import { WhatsAppCloudClient } from '@ace/whatsapp-sdk';
import { MessageSender } from '@ace/shared-types';
import { AceLogger } from '../config/logger';
import { TermiiService } from '../messaging/termii.service';
import { SELFIE_BUCKET, deleteObject, signedUrl, uploadObject } from '../common/object-storage';
import { MAX_IMAGE_BYTES, inspectImage } from '../common/image-validation';

const log = new AceLogger('OnboardingService');

export type SelfieChannel = 'WHATSAPP' | 'VOICE' | 'WEB';
export type PhotoDeliveryChannel = 'WHATSAPP' | 'SMS' | 'NONE';

export interface LinkSignatureParams {
  exp?: string;
  sig?: string;
}

/** The two priced plans. EQUITY is not here on purpose: it is an application, not a purchase. */

/**
 * Onboarding selfie capture.
 *
 * What this does: asks a customer for a photo, over the channel they are already on,
 * and stores it against their contact record.
 *
 * What it explicitly does NOT do: verify identity. There is no liveness check, no
 * face match, and no document comparison — those need a biometric provider. Every
 * response here says "captured", never "verified", so nothing downstream can treat a
 * stored photo as proof of who someone is.
 */
@Injectable()
export class OnboardingService {
  // ── Requesting ────────────────────────────────────────────────────────────

  /**
   * Determines which outbound channel is currently configured for sending photo
   * upload links to enrollees of this organization:
   *   - 'WHATSAPP': active Meta WhatsApp Cloud API config with phoneNumberId + accessToken
   *   - 'SMS': Twilio SMS credentials are configured (automatic fallback when no WhatsApp number exists)
   *   - 'NONE': neither channel is configured — Sarah must NEVER promise a link
   */
  async availablePhotoDeliveryChannel(organizationId: string): Promise<PhotoDeliveryChannel> {
    const waConfig = withWhatsAppCredentials(
      await prisma.whatsAppConfig.findFirst({ where: { organizationId, isActive: true } }).catch(() => null),
    );
    if (waConfig?.phoneNumberId && waConfig?.accessToken) {
      return 'WHATSAPP';
    }
    if (process.env.TERMII_API_KEY?.trim()) {
      return 'SMS';
    }
    if (process.env.TWILIO_ACCOUNT_SID?.trim() && process.env.TWILIO_AUTH_TOKEN?.trim() && process.env.TWILIO_PHONE_NUMBER?.trim()) {
      return 'SMS';
    }
    return 'NONE';
  }

  /**
   * Creates a signed, expiring photo-upload request and delivers it via
   * WhatsApp Cloud API when configured, automatically falling back to SMS when
   * no WhatsApp number is set.
   */
  async requestSelfie(
    organizationId: string,
    input: {
      contactId: string;
      channel?: SelfieChannel;
      purpose?: string;
      expiresInHours?: number;
      conversationId?: string;
      callSid?: string;
      requestedByUserId?: string;
      paymentLink?: { url: string; amountNaira: number; reference: string };
    }
  ) {
    const contact = await prisma.contact.findFirst({
      where: { id: input.contactId, organizationId },
    });
    if (!contact) throw new NotFoundException('Contact not found');

    const channel: SelfieChannel = input.channel ?? 'WHATSAPP';

    const request = await createSelfieRequest({
      organizationId,
      contactId: contact.id,
      channel,
      purpose: input.purpose,
      expiresInHours: input.expiresInHours,
      conversationId: input.conversationId,
      callSid: input.callSid,
      requestedByUserId: input.requestedByUserId,
    });

    // Signed, expiring web photo-upload URL (HMAC-SHA256 over token + expiry).
    const uploadUrl = selfieUploadUrl(request.token, request.expiresAt);

    // Persist the encrypted upload URL so post-call retry can deliver it if
    // delivery during the call was unavailable, without exposing the raw token
    // at rest.
    await prisma.selfieRequest.update({
      where: { id: request.id },
      data: { uploadUrl: sealUploadUrl(uploadUrl) },
    }).catch(() => {}); // non-fatal: the link is still in memory for this request

    const delivery = await this.deliverRequest(
      organizationId,
      contact,
      request.id,
      channel,
      input.purpose,
      uploadUrl,
      input.paymentLink,
    );

    if (delivery.delivered && delivery.via) {
      const prevMeta = (contact.metadata as Record<string, any>) || {};
      await prisma.contact
        .update({
          where: { id: contact.id },
          data: {
            metadata: {
              ...prevMeta,
              lastSelfieDeliveredRequestId: request.id,
              lastSelfieDeliveredVia: delivery.via,
              lastSelfieDeliveredAt: new Date().toISOString(),
            },
          },
        })
        .catch(() => {});
    }

    log.info('selfie_requested', {
      organizationId,
      requestId: request.id,
      contactId: contact.id,
      channel,
      delivered: delivery.delivered,
      via: delivery.via,
    });

    return {
      id: request.id,
      contactId: contact.id,
      channel,
      status: 'PENDING' as const,
      expiresAt: request.expiresAt,
      uploadUrl,
      delivery,
    };
  }

  /**
   * Retries delivery for a contact's latest pending selfie request (used by
   * post-call hooks when delivery was not already completed during the call).
   */
  async deliverPendingSelfieLink(
    organizationId: string,
    contactId: string,
  ): Promise<{ delivered: boolean; via: 'WHATSAPP' | 'SMS' | null; alreadyDelivered?: boolean; note: string }> {
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, organizationId },
    });
    if (!contact) {
      return { delivered: false, via: null, note: 'Contact not found.' };
    }

    const selfieReq = await prisma.selfieRequest.findFirst({
      where: { organizationId, contactId, status: 'PENDING', expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!selfieReq?.uploadUrl) {
      return { delivered: false, via: null, note: 'No pending photo request.' };
    }

    const meta = (contact.metadata as Record<string, any>) || {};
    if (meta.lastSelfieDeliveredRequestId === selfieReq.id) {
      return {
        delivered: true,
        via: (meta.lastSelfieDeliveredVia as 'WHATSAPP' | 'SMS' | null) ?? null,
        alreadyDelivered: true,
        note: 'Photo link was already delivered.',
      };
    }

    let uploadUrl: string | null = null;
    try {
      uploadUrl = openUploadUrl(selfieReq.uploadUrl);
    } catch {
      return { delivered: false, via: null, note: 'Stored upload URL could not be decrypted.' };
    }
    if (!uploadUrl) {
      return { delivered: false, via: null, note: 'Missing upload URL.' };
    }

    const paymentLink =
      meta.paymentUrl && meta.paymentReference && meta.paymentStatus === 'PENDING'
        ? {
            url: String(meta.paymentUrl),
            amountNaira: Number(meta.paymentAmountNaira ?? 0),
            reference: String(meta.paymentReference),
          }
        : undefined;

    const delivery = await this.deliverRequest(
      organizationId,
      contact,
      selfieReq.id,
      selfieReq.channel as SelfieChannel,
      selfieReq.purpose ?? undefined,
      uploadUrl,
      paymentLink,
    );

    if (delivery.delivered && delivery.via) {
      await prisma.contact
        .update({
          where: { id: contact.id },
          data: {
            metadata: {
              ...meta,
              lastSelfieDeliveredRequestId: selfieReq.id,
              lastSelfieDeliveredVia: delivery.via,
              lastSelfieDeliveredAt: new Date().toISOString(),
            },
          },
        })
        .catch(() => {});
    }

    return delivery;
  }

  /**
   * Sends the customer their prompt via WhatsApp Cloud API when configured,
   * automatically falling back to SMS when no WhatsApp number is set.
   *
   * Delivery failure does not fail the request: the row and the link still exist, and
   * an agent can copy the link out of the UI. What it must not do is claim the message
   * was sent when it was not.
   */
  private async deliverRequest(
    organizationId: string,
    contact: { id: string; fullName: string; phoneNumber: string },
    requestId: string,
    channel: SelfieChannel,
    purpose: string | undefined,
    uploadUrl: string,
    paymentLink?: { url: string; amountNaira: number; reference: string },
  ): Promise<{ delivered: boolean; via: 'WHATSAPP' | 'SMS' | null; note: string }> {
    const firstName = contact.fullName.split(' ')[0] || 'there';
    const reason = purpose ? ` for ${purpose}` : '';

    // Everything a citizen reads here names the AGENCY that asked for the photo,
    // never a scheme baked into the platform.
    const org = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { name: true, phone: true },
    });
    const agency = org?.name ?? 'our office';
    const helpline = org?.phone ? `\n\nHelpline: ${org.phone} (${agency})` : '';
    const paymentSection = paymentLink?.url
      ? `\n\nComplete your payment${paymentLink.amountNaira > 0 ? ` (NGN ${paymentLink.amountNaira.toLocaleString()})` : ''} here (Ref: ${paymentLink.reference}):\n${paymentLink.url}`
      : '';

    const body =
      channel === 'WHATSAPP'
        ? `Hi ${firstName}, this is ${agency}. To complete your registration${reason}, please upload your photograph:\n\n` +
          `📷 Take your photo here:\n${uploadUrl}${paymentSection}${helpline}`
        : `Hi ${firstName}, this is ${agency}. To complete your registration${reason}, please upload your photograph:\n${uploadUrl}${paymentSection}${helpline}`;

    // 1. Try WhatsApp Cloud API first (when PLASCHEMA's WhatsApp number is configured)
    const config = withWhatsAppCredentials(
      await prisma.whatsAppConfig.findFirst({ where: { organizationId, isActive: true } })
    );

    if (config?.phoneNumberId && config?.accessToken) {
      try {
        const client = new WhatsAppCloudClient({
          phoneNumberId: config.phoneNumberId,
          accessToken: config.accessToken,
          verifyToken: config.webhookVerifyToken ?? '',
        });
        await client.sendTextMessage(contact.phoneNumber, body);

        // Mirror into conversation transcript
        const conversation = await prisma.conversation.findFirst({
          where: { organizationId, contactId: contact.id },
          orderBy: { updatedAt: 'desc' },
        });
        if (conversation) {
          await prisma.message
            .create({
              data: {
                conversationId: conversation.id,
                sender: MessageSender.SYSTEM,
                content: body,
              },
            })
            .catch(() => {});
        }

        return { delivered: true, via: 'WHATSAPP', note: 'Sent via WhatsApp.' };
      } catch (err: any) {
        log.warn('whatsapp_delivery_failed_falling_back_to_sms', {
          organizationId,
          requestId,
          error: err?.message,
        });
      }
    }

    // 2. Automatic Termii SMS (DND) fallback when no WhatsApp number is set or WhatsApp fails
    const termii = new TermiiService();
    if (termii.isConfigured()) {
      const smsBody = `Hi ${firstName}, this is ${agency}. To complete your registration${reason}, please upload your photograph:\n${uploadUrl}${paymentSection}${helpline}`;
      const termiiRes = await termii.sendSms({
        to: contact.phoneNumber,
        message: smsBody,
        channel: 'dnd',
      });
      if (termiiRes.ok) {
        log.info('selfie_link_sent_via_termii_sms', {
          organizationId,
          contactId: contact.id,
          to: contact.phoneNumber,
          messageId: termiiRes.messageId,
          encoding: termiiRes.encoding,
        });
        return { delivered: true, via: 'SMS', note: 'Sent via Termii SMS.' };
      }
      log.warn('termii_sms_delivery_failed', { error: termiiRes.error });
    }

    // 3. Secondary Twilio SMS fallback
    const twilioSid = process.env.TWILIO_ACCOUNT_SID?.trim();
    const twilioToken = process.env.TWILIO_AUTH_TOKEN?.trim();
    const twilioFrom = process.env.TWILIO_PHONE_NUMBER?.trim();

    if (twilioSid && twilioToken && twilioFrom) {
      try {
        const params = new URLSearchParams({
          To: contact.phoneNumber,
          From: twilioFrom,
          Body: body,
        });

        const authHeader = 'Basic ' + Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64');
        const smsRes = await fetch(
          `https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`,
          {
            method: 'POST',
            headers: {
              Authorization: authHeader,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: params.toString(),
          }
        );

        if (smsRes.ok) {
          log.info('selfie_link_sent_via_sms', { organizationId, contactId: contact.id, to: contact.phoneNumber });
          return { delivered: true, via: 'SMS', note: 'Sent via SMS.' };
        } else {
          const errDetail = await smsRes.text().catch(() => '');
          log.warn('twilio_sms_delivery_failed', { status: smsRes.status, detail: errDetail });
        }
      } catch (smsErr: any) {
        log.warn('sms_delivery_exception', { error: smsErr?.message });
      }
    }

    return {
      delivered: false,
      via: null,
      note: 'WhatsApp and SMS dispatch were unavailable. Link generated for manual share.',
    };
  }

  // ── Receiving ─────────────────────────────────────────────────────────────

  /**
   * Attaches an image that arrived over WhatsApp to the contact's pending request.
   *
   * Returns null when there is nothing pending, so the normal message pipeline treats
   * the image as an ordinary attachment instead of silently swallowing it.
   */
  async attachWhatsAppSelfie(
    organizationId: string,
    contactId: string,
    bytes: Buffer
  ): Promise<{ accepted: boolean; reason?: string; requestId?: string }> {
    const request = await this.findPending(organizationId, contactId);
    if (!request) return { accepted: false };

    const inspection = inspectImage(bytes);
    if (!inspection.ok) {
      await prisma.selfieRequest.update({
        where: { id: request.id },
        data: { attempts: { increment: 1 } },
      });
      return { accepted: false, reason: inspection.reason, requestId: request.id };
    }

    await this.store(request.id, organizationId, contactId, bytes, inspection.mimeType!, 'WHATSAPP');
    return { accepted: true, requestId: request.id };
  }

  /** Resolves a raw upload token to its request, enforcing signature, expiry and attempt caps. */
  private async resolveToken(token: string, signature?: LinkSignatureParams) {
    if (!token || token.length < 20) throw new NotFoundException('This upload link is not valid.');

    const hasSigParam = Boolean(signature?.exp || signature?.sig);
    const requireSig = process.env.SELFIE_REQUIRE_SIGNED_LINK === '1';
    if (hasSigParam || requireSig) {
      const check = verifySelfieLinkSignature(token, signature?.exp, signature?.sig);
      if (!check.valid) {
        if (check.reason === 'expired') {
          throw new BadRequestException('This link has expired. Ask us for a new one.');
        }
        throw new NotFoundException('This upload link is not valid.');
      }
    }

    const request = await prisma.selfieRequest.findUnique({
      where: { tokenHash: hashSelfieToken(token) },
      include: { contact: { select: { fullName: true, metadata: true } }, organization: { select: { name: true, logoUrl: true } } },
    });
    if (!request) throw new NotFoundException('This upload link is not valid.');

    if (request.status === 'RECEIVED') {
      throw new BadRequestException('This link has already been used. Ask us for a new one if you need to send another photo.');
    }
    if (request.status === 'CANCELLED') {
      throw new BadRequestException('This request was cancelled. Ask us for a new link.');
    }
    if (request.expiresAt < new Date()) {
      await prisma.selfieRequest.updateMany({
        where: { id: request.id, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
      throw new BadRequestException('This link has expired. Ask us for a new one.');
    }
    if (request.attempts >= SELFIE_MAX_UPLOAD_ATTEMPTS) {
      throw new BadRequestException('Too many attempts on this link. Ask us for a new one.');
    }

    return request;
  }

  /**
   * What the public upload page needs to render. Deliberately minimal.
   *
   * THIS RESPONSE IS UNAUTHENTICATED. Anyone holding the link reads it — and a
   * link travels by WhatsApp, so it survives in forwarded chats, on a shared
   * handset and in a screenshot long after the upload is done. The budget is
   * therefore a first name and the agency's name: enough that the citizen can
   * tell the request is genuine and meant for them, and not enough to identify
   * them to somebody who merely came across the link.
   *
   * It did not hold that line. `fullName` was returned alongside `firstName` —
   * directly beneath the comment saying first name only — and `planType` named
   * the citizen's enrollment category. Neither was ever read by the page: the
   * only consumer declared both on its type and rendered neither, so the leak
   * bought nothing at all.
   *
   * `isFamilyPlan` stays because the page genuinely branches on it to offer the
   * dependants form. It is a boolean about the request, not a label on the
   * person, and dropping it would remove a working feature rather than a leak.
   *
   * Anything added here is publicly readable. If a new field names the citizen,
   * their contact details, their identifiers or what they are enrolled in, it
   * does not belong in this object.
   */
  async describeUploadLink(token: string, signature?: LinkSignatureParams) {
    const request = await this.resolveToken(token, signature);
    const meta = (request.contact.metadata as Record<string, any>) || {};
    const plan = (meta.planType || '').toLowerCase();
    return {
      // First name only: the page is reachable by anyone holding the link.
      firstName: request.contact.fullName.split(' ')[0] ?? '',
      organizationName: request.organization.name,
      organizationLogoUrl: request.organization.logoUrl ?? null,
      purpose: request.purpose,
      // Derived, not disclosed: whether to show the dependants form, without
      // naming which plan the citizen is on.
      isFamilyPlan: plan.includes('family') || plan.includes('informal'),
      expiresAt: request.expiresAt,
      maxBytes: MAX_IMAGE_BYTES,
    };
  }

  /** Accepts an upload from the public page with optional family dependents. */
  async submitViaLink(
    token: string,
    imageBase64: string,
    dependents?: Array<{ fullName: string; relationship: string; dob?: string }>,
    signature?: LinkSignatureParams,
  ) {
    const request = await this.resolveToken(token, signature);

    // Count the attempt before validating, so a loop of malformed uploads still
    // exhausts the cap rather than being free.
    await prisma.selfieRequest.update({ where: { id: request.id }, data: { attempts: { increment: 1 } } });

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      throw new BadRequestException('No image was received. Please take the photo again.');
    }

    // Strip a data: URL prefix if the browser sent one.
    const payload = imageBase64.includes(',') ? imageBase64.slice(imageBase64.indexOf(',') + 1) : imageBase64;

    // Guard before decoding: base64 inflates by ~4/3, so cap the encoded length too.
    if (payload.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 1024) {
      throw new BadRequestException(`That image is too large. Please send one under ${MAX_IMAGE_BYTES / 1024 / 1024}MB.`);
    }

    const bytes = Buffer.from(payload, 'base64');
    const inspection = inspectImage(bytes);
    if (!inspection.ok) throw new BadRequestException(inspection.reason);

    await this.store(request.id, request.organizationId, request.contactId, bytes, inspection.mimeType!, 'WEB');

    // If dependents were provided, store them in contact metadata
    if (Array.isArray(dependents) && dependents.length > 0) {
      const contact = await prisma.contact.findUnique({ where: { id: request.contactId } });
      if (contact) {
        const meta = (contact.metadata as Record<string, any>) || {};
        await prisma.contact.update({
          where: { id: contact.id },
          data: {
            metadata: {
              ...meta,
              dependents,
              enrollmentStatus: 'PENDING_REVIEW',
            },
          },
        });
        await prisma.note
          .create({
            data: {
              contactId: contact.id,
              content: `Family members registered: ${dependents.map((d) => `${d.fullName} (${d.relationship})`).join(', ')}`,
            },
          })
          .catch(() => {});
      }
    }

    return { accepted: true, message: 'Thank you — your photo and registration details have been received.' };
  }

  /** Persists the image and closes the request. */
  private async store(
    requestId: string,
    organizationId: string,
    contactId: string,
    bytes: Buffer,
    mimeType: string,
    via: SelfieChannel
  ) {
    const ext = mimeType.split('/')[1] ?? 'jpg';
    const storagePath = await uploadObject(SELFIE_BUCKET, organizationId, `selfie_${contactId}.${ext}`, bytes, mimeType);

    // Close the request only if it is still PENDING.
    //
    // This endpoint is reachable by anyone holding the link, so two uploads can be in
    // flight at once. An unconditional update would let the second overwrite
    // `storagePath` and strand the first object in the bucket forever — an orphaned
    // photograph of someone's face that nothing points at and no deletion will reach.
    const claimed = await prisma.selfieRequest.updateMany({
      where: { id: requestId, status: 'PENDING' },
      data: {
        status: 'RECEIVED',
        storagePath,
        mimeType,
        sizeBytes: bytes.length,
        receivedAt: new Date(),
        receivedVia: via,
        rejectionReason: null,
      },
    });

    if (claimed.count === 0) {
      // Someone else got there first. Remove what we just wrote rather than leaving it.
      await deleteObject(SELFIE_BUCKET, storagePath).catch(() => {});
      log.warn('selfie_upload_lost_race', { organizationId, requestId, contactId });
      throw new BadRequestException('This link has already been used.');
    }

    log.info('selfie_received', { organizationId, requestId, contactId, via, sizeBytes: bytes.length });
  }

  private findPending(organizationId: string, contactId: string) {
    return prisma.selfieRequest.findFirst({
      where: {
        organizationId,
        contactId,
        status: 'PENDING',
        expiresAt: { gt: new Date() },
        attempts: { lt: SELFIE_MAX_UPLOAD_ATTEMPTS },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ── Reading and removing ──────────────────────────────────────────────────

  async listRequests(organizationId: string, contactId?: string, limit = 50) {
    return prisma.selfieRequest.findMany({
      where: { organizationId, ...(contactId ? { contactId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 200),
      // The token hash is never returned: it is a credential derivative, and callers
      // have no use for it.
      select: {
        id: true, contactId: true, channel: true, status: true, purpose: true,
        expiresAt: true, attempts: true, mimeType: true, sizeBytes: true,
        receivedAt: true, receivedVia: true, rejectionReason: true, verifiedAt: true,
        createdAt: true,
        contact: { select: { id: true, fullName: true, phoneNumber: true } },
      },
    });
  }

  /** Mints a short-lived signed URL for one stored selfie. */
  async getImageUrl(organizationId: string, requestId: string) {
    const request = await prisma.selfieRequest.findFirst({ where: { id: requestId, organizationId } });
    if (!request) throw new NotFoundException('Selfie request not found');
    if (!request.storagePath) throw new BadRequestException('No photo has been received for this request yet.');

    // Five minutes: long enough to render, short enough that a copied URL from a
    // screenshot or a log line is worthless by the time anyone finds it.
    const url = await signedUrl(SELFIE_BUCKET, request.storagePath, 300);
    return { url, expiresInSeconds: 300, mimeType: request.mimeType, receivedAt: request.receivedAt };
  }

  async cancelRequest(organizationId: string, requestId: string) {
    const request = await prisma.selfieRequest.findFirst({ where: { id: requestId, organizationId } });
    if (!request) throw new NotFoundException('Selfie request not found');
    if (request.status !== 'PENDING') {
      throw new BadRequestException(`This request is already ${request.status.toLowerCase()}.`);
    }
    return prisma.selfieRequest.update({
      where: { id: requestId },
      data: { status: 'CANCELLED', rejectionReason: 'Cancelled by an operator.' },
    });
  }

  /**
   * Deletes the request and the stored image.
   *
   * A photograph of a person's face is personal data they can ask to have erased, so
   * this removes the object as well as the row — a row-only delete would leave the
   * image in the bucket forever.
   */
  async deleteRequest(organizationId: string, requestId: string) {
    const request = await prisma.selfieRequest.findFirst({ where: { id: requestId, organizationId } });
    if (!request) throw new NotFoundException('Selfie request not found');

    if (request.storagePath) {
      await deleteObject(SELFIE_BUCKET, request.storagePath);
    }
    await prisma.selfieRequest.delete({ where: { id: requestId } });

    log.info('selfie_deleted', { organizationId, requestId, hadImage: Boolean(request.storagePath) });
    return { deleted: true, imageRemoved: Boolean(request.storagePath) };
  }
}
