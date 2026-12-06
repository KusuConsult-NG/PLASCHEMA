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
} from 'lucide-react';

type PortalTab = 'facilities' | 'enquire' | 'track' | 'receipt' | 'faqs';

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

export default function CitizenPortalPage() {
  const [tab, setTab] = useState<PortalTab>('facilities');
  const [lgas, setLgas] = useState<string[]>([]);
  const [faqs, setFaqs] = useState<FaqItem[]>([]);
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [selectedLga, setSelectedLga] = useState('');
  const [facilitySearch, setFacilitySearch] = useState('');
  const [loadingFacilities, setLoadingFacilities] = useState(true);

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

  // Enrol / Renew / Complaint Form
  const [requestType, setRequestType] = useState<'enrolment' | 'renewal' | 'complaint' | 'enquiry'>('enrolment');
  const [fullName, setFullName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [formLga, setFormLga] = useState('');
  const [planType, setPlanType] = useState('Informal Sector (Individual)');
  const [category, setCategory] = useState('illegal_charges');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<{ reference: string; message: string } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    // Support Paystack redirect ?reference=... directly into the Receipt tab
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
          planType: requestType === 'enrolment' || requestType === 'renewal' ? planType : undefined,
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
              Staff sign-in
            </Link>
          </div>
        </div>

        <div className="max-w-6xl mx-auto px-5 pt-4 pb-10">
          <p className="text-[11px] uppercase tracking-[0.16em] font-semibold text-[#99c2bc]">
            Plateau State Contributory Healthcare Management Agency
          </p>
          <h1 className="font-editorial text-4xl sm:text-5xl leading-tight mt-2 max-w-2xl">
            Healthcare access across all 17 LGAs, anytime you need it.
          </h1>
          <p className="text-sm text-[#c4dcd8] mt-3 max-w-xl">
            Locate accredited hospitals and clinics, start enrolment or renewal, submit and track complaints, or verify your digital payment receipt.
          </p>
        </div>
      </header>

      {/* Navigation Tabs */}
      <div className="max-w-6xl mx-auto px-5 -mt-5">
        <div className="bg-white border border-paper-300 rounded-2xl p-1.5 shadow-sm flex flex-wrap gap-1">
          {[
            { id: 'facilities', label: 'Find a Facility', icon: Building2 },
            { id: 'enquire', label: 'Enrol / Renew / Report', icon: Send },
            { id: 'track', label: 'Track Reference', icon: FileSearch },
            { id: 'receipt', label: 'Verify Payment', icon: CreditCard },
            { id: 'faqs', label: 'Scheme FAQs', icon: BookOpen },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id as PortalTab)}
              className={`flex-1 min-w-[130px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-colors ${
                tab === id
                  ? 'bg-brand-700 text-white shadow-sm'
                  : 'text-[#3e5759] hover:bg-paper-100'
              }`}
            >
              <Icon className="w-4 h-4" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Content */}
      <main className="max-w-6xl mx-auto px-5 py-8 space-y-6">
        {/* TAB 1: Accredited Facilities */}
        {tab === 'facilities' && (
          <section className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="eyebrow">Provider Directory</p>
                <h2 className="font-editorial text-2xl mt-0.5">Accredited Healthcare Facilities</h2>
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
                {facilities.map((f) => (
                  <div key={f.id} className="card-base p-5 flex flex-col justify-between">
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-semibold text-sm text-[#0e2a2d] leading-snug">{f.name}</h3>
                        <span className="badge-teal shrink-0">{f.kind || 'Facility'}</span>
                      </div>
                      {f.address && <p className="text-xs text-[#556b6d] mt-2">{f.address}</p>}
                    </div>
                    <p className="text-xs font-semibold text-brand-700 mt-4 pt-3 border-t border-paper-200 flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5" /> {f.lga} LGA
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* TAB 2: Enrol / Renew / Complaint */}
        {tab === 'enquire' && (
          <section className="max-w-2xl mx-auto card-base p-6 sm:p-8 space-y-5">
            <div>
              <p className="eyebrow">Digital Self-Service</p>
              <h2 className="font-editorial text-2xl mt-0.5">Submit an Enrolment, Renewal, or Complaint</h2>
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

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { id: 'enrolment', label: 'New Enrolment' },
                    { id: 'renewal', label: 'Scheme Renewal' },
                    { id: 'complaint', label: 'Log Complaint' },
                    { id: 'enquiry', label: 'General Enquiry' },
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

                  {(requestType === 'enrolment' || requestType === 'renewal') && (
                    <div>
                      <label htmlFor="p-plan" className="block text-xs font-semibold text-[#3e5759] mb-1">Plan</label>
                      <select id="p-plan" value={planType} onChange={(e) => setPlanType(e.target.value)} className="select-base">
                        <option value="Informal Sector (Individual)">Informal Sector — Individual</option>
                        <option value="Informal Sector (Family of 6)">Informal Sector — Family of 6</option>
                        <option value="Formal Sector">Formal Sector (Civil Servants)</option>
                        <option value="BHCPF / Equity">BHCPF / Equity (Vulnerable Groups)</option>
                      </select>
                    </div>
                  )}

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
                    placeholder="Share your preferred facility, complaint details, or question…"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold disabled:opacity-50 transition-colors"
                >
                  {submitting ? 'Submitting…' : 'Submit Request'}
                </button>
              </form>
            )}
          </section>
        )}

        {/* TAB 3: Track Reference */}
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

        {/* TAB 4: Verify Payment Receipt */}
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
                      <dt>Enrollee ID</dt>
                      <dd className="text-right font-mono font-semibold">{payResult.enrolleeId}</dd>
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

        {/* TAB 5: Scheme FAQs */}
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
