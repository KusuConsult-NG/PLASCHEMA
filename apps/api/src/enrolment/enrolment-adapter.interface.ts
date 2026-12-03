/**
 * Typed adapter contract between the PLASCHEMA Helpline and PLASCHEMA's
 * authoritative enrolment / beneficiary management system.
 *
 * When configured (`PLASCHEMA_ENROLMENT_API_URL` + `PLASCHEMA_ENROLMENT_API_KEY`),
 * the HTTP adapter creates live enrolments (returning an official enrollee ID
 * and cover confirmation), performs live enrolment status checks, and activates
 * cover once payment is confirmed.
 *
 * When unconfigured or temporarily unavailable, callers gracefully fall back to
 * the local `enrollment-pending` queue and desk-officer callback flow — never
 * inventing an enrollee ID or claiming active cover without confirmation.
 */

export type EnrolmentAdapterMode = 'http' | 'mock' | 'unconfigured';

export type EnrolmentCoverStatus =
  | 'ACTIVE'
  | 'INACTIVE'
  | 'EXPIRED'
  | 'PENDING_PAYMENT'
  | 'PENDING_VERIFICATION'
  | 'PENDING_EQUITY_REVIEW'
  | 'SUSPENDED';

export type EnrolmentCardStatus = 'DIGITAL_ISSUED' | 'PENDING_PHOTO' | 'PENDING_COLLECTION';

export interface EnrolmentCreateRequest {
  organizationId: string;
  contactId?: string;
  phoneNumber: string;
  fullName: string;
  lga: string;
  planType: string;
  residentialAddress?: string;
  ageOrDob?: string;
  nin?: string;
  preferredHospital?: string | null;
  notes?: string;
  isEquity?: boolean;
  paymentReference?: string;
  paymentStatus?: 'PENDING' | 'PAID' | 'WAIVED_SUBSIDIZED';
}

export type EnrolmentCreateResult =
  | {
      ok: true;
      enrolleeId: string;
      coverStatus: EnrolmentCoverStatus;
      facility: string | null;
      planType: string;
      cardStatus?: EnrolmentCardStatus;
      effectiveFrom?: string;
      expiresAt?: string;
      externalRef?: string;
    }
  | {
      ok: false;
      unavailable: boolean;
      error: string;
    };

export interface EnrolmentStatusQuery {
  phoneNumber?: string;
  enrolleeId?: string;
  nin?: string;
}

export interface LiveEnrolmentRecord {
  enrolleeId: string;
  fullName: string;
  phoneNumber?: string;
  coverStatus: EnrolmentCoverStatus;
  planType: string;
  facility: string | null;
  lga: string | null;
  effectiveFrom?: string;
  expiresAt?: string;
  cardNumber?: string;
  paymentStatus?: string;
}

export type EnrolmentStatusResult =
  | {
      ok: true;
      found: true;
      record: LiveEnrolmentRecord;
    }
  | {
      ok: true;
      found: false;
    }
  | {
      ok: false;
      unavailable: boolean;
      error: string;
    };

export interface EnrolmentFinalizeRequest {
  organizationId: string;
  contactId?: string;
  enrolleeId?: string;
  phoneNumber: string;
  fullName: string;
  lga: string;
  planType: string;
  residentialAddress?: string;
  ageOrDob?: string;
  nin?: string;
  preferredHospital?: string | null;
  paymentReference: string;
  amountNaira: number;
  paidAt?: string;
}

export interface PlaschemaEnrolmentAdapter {
  readonly mode: EnrolmentAdapterMode;
  isConfigured(): boolean;
  createEnrolment(req: EnrolmentCreateRequest): Promise<EnrolmentCreateResult>;
  checkStatus(query: EnrolmentStatusQuery): Promise<EnrolmentStatusResult>;
  confirmPaymentAndActivate(req: EnrolmentFinalizeRequest): Promise<EnrolmentCreateResult>;
}
