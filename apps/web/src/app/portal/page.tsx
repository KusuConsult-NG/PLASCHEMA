'use client';

import React, { useEffect, useState } from 'react';
import { API_URL } from '@/lib/api';
import Link from 'next/link';
import {
  Plus,
  Building2,
  Search,
  CheckCircle2,
  FileSearch,
  Send,
  CreditCard,
  BookOpen,
  Phone,
  MapPin,
  AlertTriangle,
  Printer,
  UserPlus,
  ExternalLink,
  ShieldCheck,
} from 'lucide-react';

type PortalTab = 'onboard' | 'enquire' | 'facilities' | 'track' | 'receipt' | 'faqs';

interface Facility {
  id: string;
  name: string;
  kind: string | null;
  lga: string;
  address: string | null;
}

interface FaqItem {
  id: string;
  question: string;
  answer: string;
  category: string | null;
}

interface PortalCard {
  enrolleeId: string;
  fullName: string;
  lga: string | null;
  planType: string;
  primaryFacility: string;
  coverStatus: string;
  effectiveFrom: string | null;
  expiresAt: string | null;
  helpline: string;
  receiptNumber?: string | null;
}

export default function CitizenPortalPage() {
  const [tab, setTab] = useState<PortalTab>('onboard');
  const [lgas, setLgas] = useState<string[]>([]);
  const [faqs, setFaqs] = useState<FaqItem[]>([]);
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [selectedLga, setSelectedLga] = useState('');
  const [facilitySearch, setFacilitySearch] = useState('');
  const [loadingFacilities, setLoadingFacilities] = useState(true);

  // End-to-End Self-Service Onboarding & Renewal state
  const [onboardMode, setOnboardMode] = useState<'new' | 'renewal'>('new');
  const [renewQuery, setRenewQuery] = useState('');
  const [obTitle, setObTitle] = useState('Mr');
  const [obFirstName, setObFirstName] = useState('');
  const [obMiddleName, setObMiddleName] = useState('');
  const [obLastName, setObLastName] = useState('');
  const [obPhone, setObPhone] = useState('');
  const [obEmail, setObEmail] = useState('');
  const [obDob, setObDob] = useState('');
  const [obGender, setObGender] = useState('Female');
  const [obMaritalStatus, setObMaritalStatus] = useState('Single');
  const [obLga, setObLga] = useState('');
  const [obFacility, setObFacility] = useState('');
  const [obHmo, setObHmo] = useState('PLASCHEMA');
  const [obLgaFacilities, setObLgaFacilities] = useState<Facility[]>([]);
  const [obPlan, setObPlan] = useState('Informal Sector (Individual)');
  const [obIdType, setObIdType] = useState('National Identity Number');
  const [obIdNumber, setObIdNumber] = useState('');
  const [obPassportPhoto, setObPassportPhoto] = useState<string | null>(null);
  const [obIdDocument, setObIdDocument] = useState<string | null>(null);
  const [obBloodGroup, setObBloodGroup] = useState('');
  const [obGenotype, setObGenotype] = useState('');
  const [obAddress, setObAddress] = useState('');
  const [obNokFirst, setObNokFirst] = useState('');
  const [obNokMiddle, setObNokMiddle] = useState('');
  const [obNokLast, setObNokLast] = useState('');
  const [obNokPhone, setObNokPhone] = useState('');
  const [obNokRelation, setObNokRelation] = useState('');
  const [obStateRes, setObStateRes] = useState('Plateau');
  const [obLgaRes, setObLgaRes] = useState('');
  const [obSubmitting, setObSubmitting] = useState(false);
  const [obError, setObError] = useState<string | null>(null);
  const [obStep, setObStep] = useState<'form' | 'payment' | 'card'>('form');
  const [obCard, setObCard] = useState<PortalCard | null>(null);
  const [obPayment, setObPayment] = useState<{
    provider: string;
    reference: string;
    paymentUrl: string;
    amountNaira: number;
  } | null>(null);
  const [obConfirming, setObConfirming] = useState(false);

  // Complaint / Enquiry Form
  const [requestType, setRequestType] = useState<'complaint' | 'enquiry'>('complaint');
  const [fullName, setFullName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [formLga, setFormLga] = useState('');
  const [category, setCategory] = useState('illegal_charges');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<{ reference: string; message: string } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Track Case
  const [trackRef, setTrackRef] = useState('');
  const [trackResult, setTrackResult] = useState<any>(null);
  const [trackError, setTrackError] = useState<string | null>(null);
  const [tracking, setTracking] = useState(false);

  // Verify Payment Receipt
  const [payRef, setPayRef] = useState('');
  const [payResult, setPayResult] = useState<any>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const [verifyingPay, setVerifyingPay] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      const ref = sp.get('reference') || sp.get('trxref');
      if (ref) {
        setPayRef(ref);
        setTab('receipt');
        void verifyPayment(ref);
      }
    }

    fetch(`${API_URL}/api/public/portal/info`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        if (Array.isArray(data.lgas)) setLgas(data.lgas);
        if (Array.isArray(data.faqs)) setFaqs(data.faqs);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setLoadingFacilities(true);
    const params = new URLSearchParams();
    if (selectedLga) params.set('lga', selectedLga);
    if (facilitySearch.trim()) params.set('search', facilitySearch.trim());
    fetch(`${API_URL}/api/public/portal/facilities?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.facilities) setFacilities(data.facilities);
      })
      .catch(() => {})
      .finally(() => setLoadingFacilities(false));
  }, [selectedLga, facilitySearch]);

  // Load accredited centres for the enrollee's chosen LGA during onboarding.
  useEffect(() => {
    setObFacility('');
    if (!obLga) {
      setObLgaFacilities([]);
      return;
    }
    fetch(`${API_URL}/api/public/portal/facilities?lga=${encodeURIComponent(obLga)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        setObLgaFacilities(Array.isArray(data?.facilities) ? data.facilities : []);
      })
      .catch(() => setObLgaFacilities([]));
  }, [obLga]);

  const readImageFile = (file: File | undefined, setter: (v: string | null) => void) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setObError('Please choose an image smaller than 2MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setter(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleOnboard = async (e: React.FormEvent) => {
    e.preventDefault();
    setObSubmitting(true);
    setObError(null);
    try {
      const endpoint =
        onboardMode === 'renewal'
          ? `${API_URL}/api/public/portal/renew`
          : `${API_URL}/api/public/portal/onboard`;
      const payload =
        onboardMode === 'renewal'
          ? { query: renewQuery, email: obEmail || undefined }
          : {
              title: obTitle,
              firstName: obFirstName,
              middleName: obMiddleName || undefined,
              lastName: obLastName,
              phoneNumber: obPhone,
              email: obEmail || undefined,
              dateOfBirth: obDob || undefined,
              gender: obGender || undefined,
              maritalStatus: obMaritalStatus || undefined,
              lga: obLga,
              facilityName: obFacility || undefined,
              hmo: obHmo || 'PLASCHEMA',
              planType: obPlan,
              idType: obIdType,
              idNumber: obIdNumber || undefined,
              passportPhotoDataUrl: obPassportPhoto || undefined,
              idDocumentDataUrl: obIdDocument || undefined,
              bloodGroup: obBloodGroup || undefined,
              genotype: obGenotype || undefined,
              residentialAddress: obAddress,
              stateOfResidence: obStateRes,
              lgaOfResidence: obLgaRes || obLga,
              nextOfKin: {
                firstName: obNokFirst,
                middleName: obNokMiddle || undefined,
                lastName: obNokLast,
                phoneNumber: obNokPhone,
                relationship: obNokRelation || undefined,
              },
              mode: 'new',
            };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || 'Could not complete request.');
      setObCard(data.card);
      if (data.step === 'ACTIVE_CARD') {
        setObStep('card');
      } else if (data.step === 'PAYMENT_REQUIRED' && data.payment) {
        setObPayment(data.payment);
        setObStep('payment');
      } else {
        setObError(data.reason || 'Record saved; complete payment via PLASCHEMA helpline.');
        setObStep('card');
      }
    } catch (err: any) {
      setObError(err?.message || 'Could not submit request.');
    } finally {
      setObSubmitting(false);
    }
  };

  const handleConfirmOnboardingPayment = async () => {
    if (!obPayment?.reference) return;
    setObConfirming(true);
    setObError(null);
    try {
      const res = await fetch(`${API_URL}/api/public/payments/verify/${encodeURIComponent(obPayment.reference)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || 'Payment verification failed.');
      if (data.status === 'PAID') {
        setObCard((prev) =>
          prev
            ? {
                ...prev,
                enrolleeId: data.enrolleeId || prev.enrolleeId,
                coverStatus: 'ACTIVE',
                primaryFacility: data.primaryFacility || prev.primaryFacility,
                effectiveFrom: data.effectiveFrom || prev.effectiveFrom,
                expiresAt: data.expiresAt || prev.expiresAt,
                receiptNumber: data.receiptNumber || null,
              }
            : prev
        );
        setObStep('card');
      } else {
        setObError(`Payment status is currently ${data.status}. Complete checkout on Paystack first, then click Confirm.`);
      }
    } catch (err: any) {
      setObError(err?.message || 'Could not verify payment.');
    } finally {
      setObConfirming(false);
    }
  };

  const handleTrack = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trackRef.trim()) return;
    setTracking(true);
    setTrackError(null);
    setTrackResult(null);
    try {
      const res = await fetch(`${API_URL}/api/public/portal/track/${encodeURIComponent(trackRef.trim())}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || 'Reference not found.');
      setTrackResult(data);
    } catch (err: any) {
      setTrackError(err?.message || 'Could not find that reference number.');
    } finally {
      setTracking(false);
    }
  };

  const verifyPayment = async (ref: string) => {
    if (!ref.trim()) return;
    setVerifyingPay(true);
    setPayError(null);
    setPayResult(null);
    try {
      const res = await fetch(`${API_URL}/api/public/payments/verify/${encodeURIComponent(ref.trim())}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || 'Payment reference not found.');
      setPayResult(data);
    } catch (err: any) {
      setPayError(err?.message || 'Could not verify payment reference.');
    } finally {
      setVerifyingPay(false);
    }
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError(null);
    setSubmitResult(null);
    try {
      const res = await fetch(`${API_URL}/api/public/portal/enquire`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestType,
          fullName,
          phoneNumber,
          lga: formLga || undefined,
          category: requestType === 'complaint' ? category : undefined,
          details,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || 'Could not submit your request.');
      setSubmitResult({ reference: data.reference, message: data.message });
      setDetails('');
    } catch (err: any) {
      setSubmitError(err?.message || 'Could not submit request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-paper-100 text-[#0e2a2d]">
      {/* Public Top Header */}
      <header
        className="bg-brand-950 text-white"
        style={{
          backgroundImage:
            'radial-gradient(circle at 95% -15%, rgba(238,116,87,0.24), transparent 40%), radial-gradient(circle at 5% 120%, rgba(28,149,139,0.34), transparent 45%)',
        }}
      >
        <div className="max-w-6xl mx-auto px-5 py-6 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-coral-500 flex items-center justify-center shadow-md">
              <Plus className="w-5 h-5 text-white stroke-[2.8]" />
            </div>
            <div>
              <p className="font-semibold text-base tracking-wide leading-tight">PLASCHEMA</p>
              <p className="text-xs text-[#99c2bc]">Citizen Self-Service Portal</p>
            </div>
          </div>
          <div className="flex items-center gap-4 text-xs">
            <span className="inline-flex items-center gap-1.5 text-[#dcebe8]">
              <Phone className="w-3.5 h-3.5 text-coral-400" />
              24/7 Helpline: <strong>0700-700-1111</strong>
            </span>
            <Link
              href="/login"
              className="px-3.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-white font-semibold transition-colors"
            >
              Staff / Provider sign-in
            </Link>
          </div>
        </div>

        <div className="max-w-6xl mx-auto px-5 pt-4 pb-10">
          <p className="text-[11px] uppercase tracking-[0.16em] font-semibold text-[#99c2bc]">
            Plateau State Contributory Healthcare Management Agency
          </p>
          <h1 className="font-editorial text-4xl sm:text-5xl leading-tight mt-2 max-w-2xl">
            Enrol online, choose your healthcare centre, and get your digital insurance card.
          </h1>
          <p className="text-sm text-[#c4dcd8] mt-3 max-w-xl">
            Complete registration or renewal in minutes, pick your preferred accredited healthcare facility in your LGA, receive your verifiable digital card, or track any complaint reference.
          </p>
        </div>
      </header>

      {/* Navigation Tabs — single-row scrollable pill strip so no orphan tab wraps */}
      <div className="max-w-6xl mx-auto px-5 -mt-6">
        <div className="bg-white border border-paper-300 rounded-2xl p-1.5 shadow-[0_8px_24px_-12px_rgba(14,42,45,0.16)] flex items-center gap-1 overflow-x-auto">
          {[
            { id: 'onboard', label: 'Enrol / Renew', icon: UserPlus },
            { id: 'facilities', label: 'Accredited Facilities', icon: Building2 },
            { id: 'enquire', label: 'Complaints & Support', icon: Send },
            { id: 'track', label: 'Track Reference', icon: FileSearch },
            { id: 'receipt', label: 'Verify Payment', icon: CreditCard },
            { id: 'faqs', label: 'Scheme FAQs', icon: BookOpen },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id as PortalTab)}
              className={`shrink-0 flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all ${
                tab === id
                  ? 'bg-brand-700 text-white shadow-sm'
                  : 'text-[#3e5759] hover:bg-paper-100 hover:text-[#0e2a2d]'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Main Content */}
      <main className="max-w-6xl mx-auto px-5 py-8 space-y-6">
        {/* TAB 1: End-to-End Self-Service Onboarding */}
        {tab === 'onboard' && (
          <section className="max-w-2xl mx-auto card-base p-6 sm:p-8 space-y-6">
            {/* Progress Stepper */}
            <div className="flex items-center justify-between text-xs border-b border-paper-200 pb-4">
              {[
                { key: 'form', label: '1. Beneficiary Details' },
                { key: 'payment', label: '2. Payment & Facility' },
                { key: 'card', label: '3. Digital Insurance Card' },
              ].map((s) => (
                <span
                  key={s.key}
                  className={`font-semibold ${
                    obStep === s.key ? 'text-brand-700' : 'text-[#556b6d]'
                  }`}
                >
                  {s.label}
                </span>
              ))}
            </div>

            {obError && (
              <div role="alert" className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" /> {obError}
              </div>
            )}

            {/* STEP 1: Beneficiary Registration Form */}
            {obStep === 'form' && (
              <form onSubmit={handleOnboard} className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="eyebrow">Self-Service Onboarding</p>
                    <h2 className="font-editorial text-2xl mt-0.5">
                      {onboardMode === 'new' ? 'New Enrollee Registration' : 'Renew Healthcare Coverage'}
                    </h2>
                  </div>
                  <div className="flex p-1 rounded-xl bg-paper-200 text-xs">
                    <button
                      type="button"
                      onClick={() => setOnboardMode('new')}
                      className={`px-3 py-1 rounded-lg font-semibold ${onboardMode === 'new' ? 'bg-white text-[#0e2a2d] shadow-sm' : 'text-[#556b6d]'}`}
                    >
                      New
                    </button>
                    <button
                      type="button"
                      onClick={() => setOnboardMode('renewal')}
                      className={`px-3 py-1 rounded-lg font-semibold ${onboardMode === 'renewal' ? 'bg-white text-[#0e2a2d] shadow-sm' : 'text-[#556b6d]'}`}
                    >
                      Renewal
                    </button>
                  </div>
                </div>

                {onboardMode === 'renewal' ? (
                  <>
                    <div className="space-y-4">
                      <div>
                        <label htmlFor="renew-query" className="block text-xs font-semibold text-[#3e5759] mb-1">
                          Existing PLASCHEMA Card ID or Registered Phone
                        </label>
                        <input
                          id="renew-query"
                          required
                          value={renewQuery}
                          onChange={(e) => setRenewQuery(e.target.value)}
                          className="input-base font-mono py-3"
                          placeholder="e.g. PLAS-2025-880112 or 0803..."
                        />
                      </div>
                      <div>
                        <label htmlFor="renew-email" className="block text-xs font-semibold text-[#3e5759] mb-1">
                          Email (optional, for electronic receipt)
                        </label>
                        <input
                          id="renew-email"
                          type="email"
                          value={obEmail}
                          onChange={(e) => setObEmail(e.target.value)}
                          className="input-base"
                          placeholder="you@example.com"
                        />
                      </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-brand-50 border border-brand-200 text-xs text-brand-900 flex items-start gap-2.5">
                      <Building2 className="w-4 h-4 text-brand-700 shrink-0 mt-0.5" />
                      <span>
                        <strong>Instant Renewal:</strong> Your existing Card ID and chosen primary healthcare centre stay intact. Once payment is confirmed, coverage extends for another 12 months immediately.
                      </span>
                    </div>

                    <button
                      type="submit"
                      disabled={obSubmitting}
                      className="w-full py-3 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold disabled:opacity-50 transition-colors"
                    >
                      {obSubmitting ? 'Looking up Coverage…' : 'Continue to Renewal Payment'}
                    </button>
                  </>
                ) : (
                  <div className="space-y-6">
                    {/* 1. Passport Photo */}
                    <div className="p-4 rounded-2xl bg-paper-50 border border-paper-300 flex flex-col sm:flex-row items-center gap-4">
                      <div className="w-20 h-20 rounded-2xl bg-white border border-paper-300 flex items-center justify-center overflow-hidden shrink-0">
                        {obPassportPhoto ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={obPassportPhoto} alt="Passport preview" className="w-full h-full object-cover" />
                        ) : (
                          <span className="text-[11px] font-semibold text-[#556b6d] text-center px-2">Passport Photo</span>
                        )}
                      </div>
                      <div className="flex-1 text-center sm:text-left">
                        <p className="text-xs font-bold text-[#0e2a2d]">Passport Photograph</p>
                        <p className="text-[11px] text-[#556b6d] mt-0.5">
                          Printed on your PLASCHEMA Digital Insurance Card for verification at clinics &amp; pharmacies (JPG/PNG, max 2MB).
                        </p>
                        <label className="mt-2 inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white border border-paper-300 text-xs font-semibold cursor-pointer hover:border-brand-400">
                          <span>{obPassportPhoto ? 'Change Photo' : 'Upload Passport Photo'}</span>
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => readImageFile(e.target.files?.[0], setObPassportPhoto)}
                          />
                        </label>
                      </div>
                    </div>

                    {/* 2. Facility & Plan Details */}
                    <div className="space-y-3">
                      <p className="eyebrow border-b border-paper-200 pb-1.5">Facility &amp; Plan Details</p>
                      <div className="grid sm:grid-cols-3 gap-3">
                        <div>
                          <label htmlFor="ob-lga" className="block text-xs font-semibold text-[#3e5759] mb-1">LGA *</label>
                          <select id="ob-lga" required value={obLga} onChange={(e) => { setObLga(e.target.value); if (!obLgaRes) setObLgaRes(e.target.value); }} className="select-base">
                            <option value="">- Select -</option>
                            {lgas.map((l) => <option key={l} value={l}>{l}</option>)}
                          </select>
                        </div>
                        <div>
                          <label htmlFor="ob-facility" className="block text-xs font-semibold text-[#3e5759] mb-1">Facility of Choice *</label>
                          {obLgaFacilities.length > 0 ? (
                            <select id="ob-facility" required value={obFacility} onChange={(e) => setObFacility(e.target.value)} className="select-base">
                              <option value="">Choose centre in {obLga}…</option>
                              {obLgaFacilities.map((f) => (
                                <option key={f.id} value={`${f.name} (${f.lga})`}>
                                  {f.name}{f.kind ? ` — ${f.kind}` : ''}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              id="ob-facility"
                              required
                              value={obFacility}
                              onChange={(e) => setObFacility(e.target.value)}
                              className="input-base"
                              placeholder={obLga ? `Preferred centre in ${obLga}` : 'Select LGA first'}
                            />
                          )}
                        </div>
                        <div>
                          <label htmlFor="ob-hmo" className="block text-xs font-semibold text-[#3e5759] mb-1">HMO *</label>
                          <input
                            id="ob-hmo"
                            type="text"
                            value="PLASCHEMA"
                            readOnly
                            className="input-base bg-paper-100 font-semibold cursor-not-allowed"
                          />
                        </div>
                      </div>
                      <div>
                        <label htmlFor="ob-plan" className="block text-xs font-semibold text-[#3e5759] mb-1">Healthcare Plan *</label>
                        <select id="ob-plan" value={obPlan} onChange={(e) => setObPlan(e.target.value)} className="select-base">
                          <option value="Informal Sector (Individual)">Informal Sector — Individual (₦12,000/yr)</option>
                          <option value="Informal Sector (Family of 6)">Informal Sector — Family of 6 (₦50,000/yr)</option>
                          <option value="Formal Sector">Formal Sector — Civil Servants (Payroll)</option>
                          <option value="BHCPF / Equity">BHCPF / Equity — Vulnerable Groups (No Fee)</option>
                        </select>
                      </div>
                    </div>

                    {/* 3. Personal Details */}
                    <div className="space-y-3">
                      <p className="eyebrow border-b border-paper-200 pb-1.5">Personal Details</p>
                      <div className="grid grid-cols-3 gap-3">
                        <div>
                          <label htmlFor="ob-title" className="block text-xs font-semibold text-[#3e5759] mb-1">Title *</label>
                          <select id="ob-title" required value={obTitle} onChange={(e) => setObTitle(e.target.value)} className="select-base">
                            {['Mr', 'Mrs', 'Miss', 'Ms', 'Dr', 'Prof', 'Chief', 'Alhaji', 'Mallam'].map((t) => (
                              <option key={t} value={t}>{t}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label htmlFor="ob-gender" className="block text-xs font-semibold text-[#3e5759] mb-1">Gender *</label>
                          <select id="ob-gender" required value={obGender} onChange={(e) => setObGender(e.target.value)} className="select-base">
                            <option value="Female">Female</option>
                            <option value="Male">Male</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor="ob-marital" className="block text-xs font-semibold text-[#3e5759] mb-1">Marital Status *</label>
                          <select id="ob-marital" required value={obMaritalStatus} onChange={(e) => setObMaritalStatus(e.target.value)} className="select-base">
                            {['Single', 'Married', 'Divorced', 'Widowed'].map((m) => (
                              <option key={m} value={m}>{m}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className="grid sm:grid-cols-3 gap-3">
                        <div>
                          <label htmlFor="ob-first" className="block text-xs font-semibold text-[#3e5759] mb-1">First Name *</label>
                          <input id="ob-first" required value={obFirstName} onChange={(e) => setObFirstName(e.target.value)} className="input-base" placeholder="First name" />
                        </div>
                        <div>
                          <label htmlFor="ob-middle" className="block text-xs font-semibold text-[#3e5759] mb-1">Middle Name</label>
                          <input id="ob-middle" value={obMiddleName} onChange={(e) => setObMiddleName(e.target.value)} className="input-base" placeholder="Optional" />
                        </div>
                        <div>
                          <label htmlFor="ob-last" className="block text-xs font-semibold text-[#3e5759] mb-1">Last Name *</label>
                          <input id="ob-last" required value={obLastName} onChange={(e) => setObLastName(e.target.value)} className="input-base" placeholder="Surname" />
                        </div>
                      </div>
                      <div className="grid sm:grid-cols-3 gap-3">
                        <div>
                          <label htmlFor="ob-email" className="block text-xs font-semibold text-[#3e5759] mb-1">Email</label>
                          <input id="ob-email" type="email" value={obEmail} onChange={(e) => setObEmail(e.target.value)} className="input-base" placeholder="you@example.com" />
                        </div>
                        <div>
                          <label htmlFor="ob-phone" className="block text-xs font-semibold text-[#3e5759] mb-1">Phone Number *</label>
                          <input id="ob-phone" required value={obPhone} onChange={(e) => setObPhone(e.target.value)} className="input-base" placeholder="0803 000 0000" />
                        </div>
                        <div>
                          <label htmlFor="ob-dob" className="block text-xs font-semibold text-[#3e5759] mb-1">Date of Birth *</label>
                          <input id="ob-dob" required type="date" value={obDob} onChange={(e) => setObDob(e.target.value)} className="input-base" />
                        </div>
                      </div>
                    </div>

                    {/* 4. Identification */}
                    <div className="space-y-3">
                      <p className="eyebrow border-b border-paper-200 pb-1.5">Identification</p>
                      <div className="grid sm:grid-cols-2 gap-3">
                        <div>
                          <label htmlFor="ob-id-type" className="block text-xs font-semibold text-[#3e5759] mb-1">Type of ID *</label>
                          <select id="ob-id-type" required value={obIdType} onChange={(e) => setObIdType(e.target.value)} className="select-base">
                            <option value="National Identity Number">National Identity Number (NIN)</option>
                            <option value="Voter's Card">Voter&apos;s Card</option>
                            <option value="International Passport">International Passport</option>
                            <option value="Driver's License">Driver&apos;s License</option>
                            <option value="Work ID">Work ID</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor="ob-id-num" className="block text-xs font-semibold text-[#3e5759] mb-1">ID Number</label>
                          <input id="ob-id-num" value={obIdNumber} onChange={(e) => setObIdNumber(e.target.value)} className="input-base font-mono" placeholder="Optional ID / NIN number" />
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-paper-50 border border-paper-300 text-xs font-semibold cursor-pointer hover:border-brand-400">
                          <span>{obIdDocument ? 'Change ID Document' : 'Upload ID Document Image'}</span>
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => readImageFile(e.target.files?.[0], setObIdDocument)}
                          />
                        </label>
                        {obIdDocument && <span className="text-xs font-semibold text-emerald-700">✓ ID image attached</span>}
                      </div>
                    </div>

                    {/* 5. Medical & Address Information */}
                    <div className="space-y-3">
                      <p className="eyebrow border-b border-paper-200 pb-1.5">Medical &amp; Address Information</p>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label htmlFor="ob-blood" className="block text-xs font-semibold text-[#3e5759] mb-1">Blood Group</label>
                          <select id="ob-blood" value={obBloodGroup} onChange={(e) => setObBloodGroup(e.target.value)} className="select-base">
                            <option value="">- Select -</option>
                            {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((b) => (
                              <option key={b} value={b}>{b}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label htmlFor="ob-geno" className="block text-xs font-semibold text-[#3e5759] mb-1">Genotype</label>
                          <select id="ob-geno" value={obGenotype} onChange={(e) => setObGenotype(e.target.value)} className="select-base">
                            <option value="">- Select -</option>
                            {['AA', 'AS', 'SS', 'AC', 'SC'].map((g) => (
                              <option key={g} value={g}>{g}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div>
                        <label htmlFor="ob-addr" className="block text-xs font-semibold text-[#3e5759] mb-1">Residential Address *</label>
                        <textarea id="ob-addr" required rows={2} value={obAddress} onChange={(e) => setObAddress(e.target.value)} className="input-base" placeholder="House number, street, community…" />
                      </div>
                    </div>

                    {/* 6. Next of Kin Details */}
                    <div className="space-y-3">
                      <p className="eyebrow border-b border-paper-200 pb-1.5">Next of Kin Details</p>
                      <div className="grid sm:grid-cols-3 gap-3">
                        <div>
                          <label htmlFor="nok-first" className="block text-xs font-semibold text-[#3e5759] mb-1">First Name *</label>
                          <input id="nok-first" required value={obNokFirst} onChange={(e) => setObNokFirst(e.target.value)} className="input-base" />
                        </div>
                        <div>
                          <label htmlFor="nok-mid" className="block text-xs font-semibold text-[#3e5759] mb-1">Middle Name</label>
                          <input id="nok-mid" value={obNokMiddle} onChange={(e) => setObNokMiddle(e.target.value)} className="input-base" />
                        </div>
                        <div>
                          <label htmlFor="nok-last" className="block text-xs font-semibold text-[#3e5759] mb-1">Last Name *</label>
                          <input id="nok-last" required value={obNokLast} onChange={(e) => setObNokLast(e.target.value)} className="input-base" />
                        </div>
                      </div>
                      <div className="grid sm:grid-cols-2 gap-3">
                        <div>
                          <label htmlFor="nok-phone" className="block text-xs font-semibold text-[#3e5759] mb-1">Emergency Phone Number *</label>
                          <input id="nok-phone" required value={obNokPhone} onChange={(e) => setObNokPhone(e.target.value)} className="input-base" placeholder="0803 000 0000" />
                        </div>
                        <div>
                          <label htmlFor="nok-rel" className="block text-xs font-semibold text-[#3e5759] mb-1">Relationship with Emergency Contact</label>
                          <select id="nok-rel" value={obNokRelation} onChange={(e) => setObNokRelation(e.target.value)} className="select-base">
                            <option value="">- Select -</option>
                            {['Spouse', 'Parent', 'Child', 'Sibling', 'Relative', 'Friend', 'Other'].map((r) => (
                              <option key={r} value={r}>{r}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>

                    {/* 7. State & LGA Details */}
                    <div className="space-y-3">
                      <p className="eyebrow border-b border-paper-200 pb-1.5">State &amp; LGA Details</p>
                      <div className="grid sm:grid-cols-2 gap-3">
                        <div>
                          <label htmlFor="ob-state-res" className="block text-xs font-semibold text-[#3e5759] mb-1">State of Residence</label>
                          <input id="ob-state-res" value={obStateRes} onChange={(e) => setObStateRes(e.target.value)} className="input-base" />
                        </div>
                        <div>
                          <label htmlFor="ob-lga-res" className="block text-xs font-semibold text-[#3e5759] mb-1">LGA of Residence</label>
                          <select id="ob-lga-res" value={obLgaRes} onChange={(e) => setObLgaRes(e.target.value)} className="select-base">
                            <option value="">- Select -</option>
                            {lgas.map((l) => <option key={l} value={l}>{l}</option>)}
                          </select>
                        </div>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={obSubmitting}
                      className="w-full py-3.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold disabled:opacity-50 transition-colors shadow-sm"
                    >
                      {obSubmitting ? 'Submitting Enrollment…' : 'Submit for Review & Continue to Payment'}
                    </button>
                  </div>
                )}
              </form>
            )}

            {/* STEP 2: Payment & PLASCHEMA Facility Assignment */}
            {obStep === 'payment' && obCard && obPayment && (
              <div className="space-y-5">
                <div>
                  <p className="eyebrow">Step 2 · Payment &amp; Activation</p>
                  <h2 className="font-editorial text-2xl mt-0.5">Complete Scheme Payment</h2>
                  <p className="text-xs text-[#556b6d] mt-1">
                    Your PLASCHEMA Card ID and primary healthcare facility have been assigned. Complete payment to activate your card immediately.
                  </p>
                </div>

                <div className="p-5 rounded-2xl bg-paper-100 border border-paper-300 space-y-2.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-[#556b6d]">Beneficiary</span>
                    <span className="font-semibold">{obCard.fullName}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#556b6d]">Reserved Card ID</span>
                    <span className="font-mono font-bold text-brand-700">{obCard.enrolleeId}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#556b6d]">Selected Healthcare Centre</span>
                    <span className="font-semibold text-right">{obCard.primaryFacility}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#556b6d]">Plan</span>
                    <span className="font-medium">{obCard.planType}</span>
                  </div>
                  <div className="flex justify-between pt-2 border-t border-paper-300">
                    <span className="font-semibold">Amount Due</span>
                    <span className="font-editorial text-xl tabular-nums text-brand-700">
                      ₦{obPayment.amountNaira.toLocaleString()}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-3">
                  {obPayment.provider !== 'mock' && (
                    <a
                      href={obPayment.paymentUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex-1 inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl border border-brand-600 text-brand-700 font-semibold text-xs hover:bg-brand-50"
                    >
                      Pay via Paystack <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={handleConfirmOnboardingPayment}
                    disabled={obConfirming}
                    className="flex-1 inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-brand-600 hover:bg-brand-700 text-white font-semibold text-xs disabled:opacity-50"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    {obConfirming
                      ? 'Confirming Payment…'
                      : obPayment.provider === 'mock'
                        ? 'Complete Payment & Activate Card'
                        : 'I Have Paid — Verify & Activate Card'}
                  </button>
                </div>
              </div>
            )}

            {/* STEP 3: Active Digital Insurance Card */}
            {obStep === 'card' && obCard && (
              <div className="space-y-5">
                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 flex items-start gap-3">
                  <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                  <div className="text-xs">
                    <p className="font-bold">Enrolment Complete — Your PLASCHEMA Card Is Ready</p>
                    <p className="mt-0.5">
                      Present Card ID <strong className="font-mono">{obCard.enrolleeId}</strong> at your assigned facility or any accredited pharmacy for instant verification.
                    </p>
                  </div>
                </div>

                <div
                  className="rounded-[22px] p-6 text-white bg-brand-900 shadow-lg space-y-4"
                  style={{
                    backgroundImage:
                      'radial-gradient(circle at 95% 110%, rgba(238,116,87,0.28), transparent 45%), radial-gradient(circle at 10% -20%, rgba(28,149,139,0.35), transparent 50%)',
                  }}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-10 h-10 rounded-xl bg-coral-500 flex items-center justify-center">
                        <Plus className="w-5 h-5 text-white stroke-[2.8]" />
                      </div>
                      <div>
                        <p className="text-[10.5px] uppercase tracking-[0.16em] text-[#b5dfd8] font-semibold">
                          PLASCHEMA Digital Insurance Card
                        </p>
                        <p className="font-mono text-base font-bold">{obCard.enrolleeId}</p>
                      </div>
                    </div>
                    <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/25 text-emerald-100 border border-emerald-400/40">
                      {obCard.coverStatus}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-[11px] text-[#b5dfd8] uppercase">Beneficiary</p>
                      <p className="font-editorial text-2xl">{obCard.fullName}</p>
                      <p className="text-xs text-[#cfe3df] mt-0.5">{obCard.planType} · {obCard.lga} LGA</p>
                    </div>
                    {obPassportPhoto && (
                      <img
                        src={obPassportPhoto}
                        alt={obCard.fullName}
                        className="w-16 h-16 rounded-xl object-cover border-2 border-white/30 shrink-0"
                      />
                    )}
                  </div>

                  <div className="p-3 rounded-xl bg-white/10 text-xs">
                    <p className="text-[#b5dfd8] text-[10.5px] uppercase tracking-wider">Primary Healthcare Centre</p>
                    <p className="font-semibold text-white mt-0.5">{obCard.primaryFacility}</p>
                  </div>

                  <div className="grid grid-cols-2 gap-3 pt-2 border-t border-white/15 text-xs">
                    <div>
                      <p className="text-[#b5dfd8]">Valid From</p>
                      <p className="font-mono font-semibold">{obCard.effectiveFrom || '—'}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-[#b5dfd8]">Valid Until</p>
                      <p className="font-mono font-semibold">{obCard.expiresAt ? obCard.expiresAt.slice(0, 10) : '—'}</p>
                    </div>
                  </div>
                  {obCard.receiptNumber && (
                    <p className="text-[11px] text-[#b5dfd8]">
                      Electronic Receipt: <strong className="font-mono text-white">{obCard.receiptNumber}</strong>
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setObStep('form');
                      setObCard(null);
                      setObPayment(null);
                      setObFirstName('');
                      setObMiddleName('');
                      setObLastName('');
                      setObPhone('');
                      setObPassportPhoto(null);
                      setObIdDocument(null);
                    }}
                    className="px-4 py-2 rounded-xl border border-paper-300 text-xs font-semibold"
                  >
                    Enrol Another Beneficiary
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print / Save Digital Card
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* TAB 2: Accredited Facilities */}
        {tab === 'facilities' && (
          <section className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="eyebrow">Provider Directory</p>
                <h2 className="font-editorial text-2xl mt-0.5">Accredited Healthcare Facilities</h2>
                <p className="text-xs text-[#556b6d] mt-1">
                  Browse accredited primary, secondary, and tertiary healthcare centres across all 17 Plateau State LGAs.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                <select
                  aria-label="Filter by LGA"
                  value={selectedLga}
                  onChange={(e) => setSelectedLga(e.target.value)}
                  className="select-base sm:w-48"
                >
                  <option value="">All 17 LGAs</option>
                  {lgas.map((l) => (
                    <option key={l} value={l}>{l}</option>
                  ))}
                </select>
                <div className="relative flex-1 sm:w-64">
                  <Search className="w-4 h-4 text-[#556b6d] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    value={facilitySearch}
                    onChange={(e) => setFacilitySearch(e.target.value)}
                    placeholder="Search hospital or clinic…"
                    className="input-base pl-10"
                  />
                </div>
              </div>
            </div>

            {loadingFacilities ? (
              <div className="card-base p-10 text-center text-sm text-[#556b6d]">Loading accredited facilities…</div>
            ) : facilities.length === 0 ? (
              <div className="card-base p-10 text-center text-sm text-[#556b6d]">
                No facilities matched your filter. Try selecting another LGA or clearing your search.
              </div>
            ) : (
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {facilities.map((f) => {
                  const tags = (f.kind || 'Facility')
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
                  return (
                    <div key={f.id} className="card-base p-5 flex flex-col justify-between min-w-0 overflow-hidden">
                      <div className="min-w-0">
                        <h3 className="font-semibold text-sm text-[#0e2a2d] leading-snug break-words">{f.name}</h3>
                        <div className="flex flex-wrap gap-1.5 mt-2">
                          {tags.slice(0, 3).map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-brand-50 text-brand-800 border border-brand-200/70 max-w-full truncate"
                            >
                              {tag}
                            </span>
                          ))}
                          {tags.length > 3 && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-paper-200 text-[#3e5759]">
                              +{tags.length - 3} more
                            </span>
                          )}
                        </div>
                        {f.address && (
                          <p className="text-xs text-[#556b6d] mt-2.5 leading-relaxed break-words">{f.address}</p>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-brand-700 mt-4 pt-3 border-t border-paper-200 flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 shrink-0" /> {f.lga} LGA
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* TAB 3: Complaints & Support */}
        {tab === 'enquire' && (
          <section className="max-w-2xl mx-auto card-base p-6 sm:p-8 space-y-5">
            <div>
              <p className="eyebrow">Beneficiary Support</p>
              <h2 className="font-editorial text-2xl mt-0.5">Log a Complaint or Support Enquiry</h2>
              <p className="text-xs text-[#556b6d] mt-1">
                Every submission receives an instant reference number you can track anytime.
              </p>
            </div>

            {submitResult ? (
              <div className="p-5 rounded-2xl bg-brand-50 border border-brand-200 space-y-3">
                <div className="flex items-center gap-2 text-brand-800 font-semibold text-sm">
                  <CheckCircle2 className="w-5 h-5" /> Request submitted
                </div>
                <p className="text-xs text-[#3e5759]">{submitResult.message}</p>
                <p className="text-sm font-mono font-bold bg-white px-4 py-2.5 rounded-xl border border-brand-200 inline-block">
                  Reference: {submitResult.reference}
                </p>
                <div>
                  <button
                    onClick={() => {
                      setTrackRef(submitResult.reference);
                      setSubmitResult(null);
                      setTab('track');
                    }}
                    className="text-xs font-semibold text-brand-700 underline"
                  >
                    Track this reference →
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmitRequest} className="space-y-4">
                {submitError && (
                  <div role="alert" className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" /> {submitError}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  {[
                    { id: 'complaint', label: 'Log a Facility Complaint' },
                    { id: 'enquiry', label: 'General Support Enquiry' },
                  ].map((opt) => (
                    <button
                      type="button"
                      key={opt.id}
                      onClick={() => setRequestType(opt.id as any)}
                      className={`px-3 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                        requestType === opt.id
                          ? 'bg-brand-700 text-white border-brand-700'
                          : 'bg-white border-paper-300 text-[#3e5759] hover:border-brand-300'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="p-name" className="block text-xs font-semibold text-[#3e5759] mb-1">Full Name</label>
                    <input id="p-name" required value={fullName} onChange={(e) => setFullName(e.target.value)} className="input-base" placeholder="e.g. Grace Pam" />
                  </div>
                  <div>
                    <label htmlFor="p-phone" className="block text-xs font-semibold text-[#3e5759] mb-1">Phone Number</label>
                    <input id="p-phone" required value={phoneNumber} onChange={(e) => setPhoneNumber(e.target.value)} className="input-base" placeholder="0803 000 0000" />
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="p-lga" className="block text-xs font-semibold text-[#3e5759] mb-1">LGA</label>
                    <select id="p-lga" value={formLga} onChange={(e) => setFormLga(e.target.value)} className="select-base">
                      <option value="">Select your LGA…</option>
                      {lgas.map((l) => <option key={l} value={l}>{l}</option>)}
                    </select>
                  </div>

                  {requestType === 'complaint' && (
                    <div>
                      <label htmlFor="p-cat" className="block text-xs font-semibold text-[#3e5759] mb-1">Complaint Type</label>
                      <select id="p-cat" value={category} onChange={(e) => setCategory(e.target.value)} className="select-base">
                        <option value="illegal_charges">Illegal Charges at Facility</option>
                        <option value="drugs_out_of_stock">Drugs Out of Stock</option>
                        <option value="refused_treatment">Refused Treatment</option>
                        <option value="quality_of_care">Quality of Care</option>
                        <option value="staff_conduct">Staff Conduct</option>
                        <option value="id_card">ID Card Issue</option>
                        <option value="other">Other</option>
                      </select>
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor="p-details" className="block text-xs font-semibold text-[#3e5759] mb-1">Details</label>
                  <textarea
                    id="p-details"
                    required
                    rows={4}
                    value={details}
                    onChange={(e) => setDetails(e.target.value)}
                    className="input-base"
                    placeholder="Describe the issue, facility involved, or question…"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold disabled:opacity-50 transition-colors"
                >
                  {submitting ? 'Submitting…' : 'Submit'}
                </button>
              </form>
            )}
          </section>
        )}

        {/* TAB 4: Track Reference */}
        {tab === 'track' && (
          <section className="max-w-xl mx-auto card-base p-6 sm:p-8 space-y-5">
            <div>
              <p className="eyebrow">Case &amp; Request Tracking</p>
              <h2 className="font-editorial text-2xl mt-0.5">Track Your Reference Number</h2>
              <p className="text-xs text-[#556b6d] mt-1">
                Enter your complaint or callback reference number to check live progress.
              </p>
            </div>
            <form onSubmit={handleTrack} className="flex gap-2">
              <input
                value={trackRef}
                onChange={(e) => setTrackRef(e.target.value)}
                placeholder="e.g. TICK-1A2B3C4D or CB-..."
                className="input-base flex-1 font-mono"
              />
              <button
                type="submit"
                disabled={tracking}
                className="px-5 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                {tracking ? 'Checking…' : 'Track'}
              </button>
            </form>

            {trackError && (
              <div role="alert" className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs">
                {trackError}
              </div>
            )}

            {trackResult && (
              <div className="p-5 rounded-2xl bg-brand-50 border border-brand-200 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-sm font-bold">{trackResult.reference}</span>
                  <span className={trackResult.resolved ? 'badge-green' : 'badge-teal'}>
                    {String(trackResult.stage || trackResult.status).toLowerCase().replace(/_/g, ' ')}
                  </span>
                </div>
                <dl className="grid grid-cols-2 gap-y-2 text-xs text-[#3e5759]">
                  <dt>Type</dt>
                  <dd className="text-right capitalize font-medium">{trackResult.kind}</dd>
                  {trackResult.lga && (
                    <>
                      <dt>LGA</dt>
                      <dd className="text-right font-medium">{trackResult.lga}</dd>
                    </>
                  )}
                  <dt>Submitted</dt>
                  <dd className="text-right">{new Date(trackResult.createdAt).toLocaleDateString()}</dd>
                  <dt>Last Updated</dt>
                  <dd className="text-right">{new Date(trackResult.updatedAt).toLocaleDateString()}</dd>
                </dl>
              </div>
            )}
          </section>
        )}

        {/* TAB 5: Verify Payment Receipt */}
        {tab === 'receipt' && (
          <section className="max-w-xl mx-auto card-base p-6 sm:p-8 space-y-5">
            <div>
              <p className="eyebrow">Payment Confirmation</p>
              <h2 className="font-editorial text-2xl mt-0.5">Verify Digital Payment</h2>
              <p className="text-xs text-[#556b6d] mt-1">
                Enter your Paystack payment reference to verify payment status and print confirmation.
              </p>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void verifyPayment(payRef);
              }}
              className="flex gap-2"
            >
              <input
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                placeholder="Enter payment reference…"
                className="input-base flex-1 font-mono"
              />
              <button
                type="submit"
                disabled={verifyingPay}
                className="px-5 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                {verifyingPay ? 'Verifying…' : 'Verify'}
              </button>
            </form>

            {payError && (
              <div role="alert" className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs">
                {payError}
              </div>
            )}

            {payResult && (
              <div className="p-5 rounded-2xl bg-brand-50 border border-brand-200 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-sm font-bold">{payResult.reference}</span>
                  <span className={payResult.status === 'PAID' ? 'badge-green' : 'badge-amber'}>
                    {payResult.status}
                  </span>
                </div>
                <dl className="grid grid-cols-2 gap-y-2 text-xs text-[#3e5759]">
                  {payResult.enrolleeId && (
                    <>
                      <dt>Card ID</dt>
                      <dd className="text-right font-mono font-semibold">{payResult.enrolleeId}</dd>
                    </>
                  )}
                  {payResult.primaryFacility && (
                    <>
                      <dt>Assigned Facility</dt>
                      <dd className="text-right font-semibold">{payResult.primaryFacility}</dd>
                    </>
                  )}
                  {payResult.receiptNumber && (
                    <>
                      <dt>Receipt No.</dt>
                      <dd className="text-right font-mono">{payResult.receiptNumber}</dd>
                    </>
                  )}
                  <dt>Coverage Status</dt>
                  <dd className="text-right font-semibold">{payResult.coverStatus || payResult.enrollmentStatus || 'Pending'}</dd>
                </dl>
                {payResult.status === 'PAID' && (
                  <button
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print Confirmation
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        {/* TAB 6: Scheme FAQs */}
        {tab === 'faqs' && (
          <section className="max-w-3xl mx-auto space-y-4">
            <div>
              <p className="eyebrow">Approved Knowledge Base</p>
              <h2 className="font-editorial text-2xl mt-0.5">Frequently Asked Questions</h2>
            </div>
            {faqs.length === 0 ? (
              <div className="card-base p-8 text-center text-sm text-[#556b6d]">
                No public FAQs published yet. Call <strong>0700-700-1111</strong> for 24/7 assistance.
              </div>
            ) : (
              <div className="space-y-3">
                {faqs.map((faq) => (
                  <details key={faq.id} className="card-base p-5 group">
                    <summary className="font-semibold text-sm text-[#0e2a2d] cursor-pointer list-none flex items-center justify-between gap-4">
                      <span>{faq.question}</span>
                      <span className="text-brand-700 font-bold group-open:rotate-45 transition-transform">+</span>
                    </summary>
                    <p className="text-xs text-[#3e5759] leading-relaxed mt-3 pt-3 border-t border-paper-200 whitespace-pre-line">
                      {faq.answer}
                    </p>
                  </details>
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      <footer className="border-t border-paper-300 mt-12 py-6 text-center text-xs text-[#556b6d]">
        Plateau State Contributory Healthcare Management Agency (PLASCHEMA) · 24/7 Helpline: 0700-700-1111
      </footer>
    </div>
  );
}
