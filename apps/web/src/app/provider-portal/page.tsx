'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { API_URL, api, apiFetch } from '@/lib/api';
import { RoleNotice } from '@/components/RoleNotice';
import {
  ShieldCheck,
  ShieldAlert,
  Search,
  RefreshCw,
  Copy,
  Printer,
  CheckCircle2,
  XCircle,
  Clock,
  Pill,
  Stethoscope,
  Plus,
  Building2,
} from 'lucide-react';

interface VerificationResult {
  verified: boolean;
  eligibility: 'ELIGIBLE' | 'EXPIRED' | 'PENDING_PAYMENT' | 'NOT_FOUND';
  verificationCode: string;
  verifiedAt: string;
  serviceType: string;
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

interface VerificationLogEntry {
  verificationCode: string;
  verifiedAt: string;
  serviceType: string;
  facilityName: string;
  verifierName: string;
  eligibility: string;
  enrolleeId: string;
  enrolleeName: string;
  planType: string;
}

interface VerificationSummary {
  totalToday: number;
  eligibleToday: number;
  rejectedToday: number;
  pharmacyToday: number;
  totalAllTime: number;
}

const SERVICE_TYPES = [
  { value: 'consultation', label: 'Outpatient Consultation' },
  { value: 'pharmacy', label: 'Pharmacy / Drug Dispensing' },
  { value: 'lab', label: 'Laboratory / Diagnostics' },
  { value: 'maternity', label: 'Maternity / Antenatal' },
  { value: 'referral', label: 'Specialist Referral' },
  { value: 'emergency', label: 'Emergency Care' },
] as const;

export default function ProviderVerificationPage() {
  const [query, setQuery] = useState('');
  const [facilityName, setFacilityName] = useState('');
  const [lockedFacility, setLockedFacility] = useState<string | null>(null);
  const [serviceType, setServiceType] = useState('consultation');
  const [facilities, setFacilities] = useState<Array<{ id: string; name: string; lga: string }>>([]);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<VerificationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [summary, setSummary] = useState<VerificationSummary | null>(null);
  const [log, setLog] = useState<VerificationLogEntry[]>([]);
  const [loadingLog, setLoadingLog] = useState(true);

  const loadLog = useCallback(async () => {
    setLoadingLog(true);
    try {
      const res = await apiFetch(`${API_URL}/api/provider/verifications`);
      if (res.ok) {
        const data = await res.json();
        setSummary(data.summary ?? null);
        setLog(Array.isArray(data.verifications) ? data.verifications : []);
      }
    } catch {
      /* keep silent */
    } finally {
      setLoadingLog(false);
    }
  }, []);

  useEffect(() => {
    void loadLog();
    try {
      const u = JSON.parse(localStorage.getItem('ace_user') || '{}');
      if (u?.role === 'PROVIDER') {
        const fac = u.providerFacility || 'Accredited Provider Desk';
        setLockedFacility(fac);
        setFacilityName(fac);
        return;
      }
    } catch {
      /* ignore */
    }
    api.catalogue
      .listLocations()
      .then((locs) => {
        if (Array.isArray(locs)) setFacilities(locs);
      })
      .catch(() => {});
  }, [loadLog]);

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setChecking(true);
    setError(null);
    setCopied(false);
    try {
      const res = await apiFetch(`${API_URL}/api/provider/verify-card`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: query.trim(),
          facilityName: facilityName.trim() || undefined,
          serviceType,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      setResult(data);
      void loadLog();
    } catch (err: any) {
      setError(err?.message || 'Could not verify card reference.');
    } finally {
      setChecking(false);
    }
  };

  const eligibilityBadge = (eligibility: string) => {
    if (eligibility === 'ELIGIBLE') return 'badge-green';
    if (eligibility === 'EXPIRED' || eligibility === 'NOT_FOUND') return 'badge-red';
    return 'badge-amber';
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      <RoleNotice path="/provider-portal" />

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Network · Healthcare Centres &amp; Pharmacies</p>
          <h1 className="font-editorial text-[32px] leading-tight text-[#0e2a2d] dark:text-white mt-1">
            Provider &amp; Pharmacy Verification Desk
          </h1>
          <p className="text-sm text-[#3e5759] dark:text-[#94b3b0] mt-1">
            Verify an enrollee&apos;s PLASCHEMA insurance card reference in real time before consultation or drug dispensing.
          </p>
        </div>
        <button
          onClick={() => void loadLog()}
          disabled={loadingLog}
          className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-semibold border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-[#dcebe8] hover:border-brand-300 dark:hover:border-brand-600 transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingLog ? 'animate-spin' : ''}`} />
          Refresh Log
        </button>
      </header>

      {/* Today's Verification Metrics */}
      <section aria-label="Verification summary" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="card-base p-5">
          <p className="eyebrow">Checks Today</p>
          <p className="font-editorial text-3xl tabular-nums text-[#0e2a2d] dark:text-white mt-2">
            {summary ? summary.totalToday.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">
            {summary ? `${summary.totalAllTime} total recorded` : 'Card lookups'}
          </p>
        </div>
        <div className="card-base p-5">
          <p className="eyebrow">Eligible Approved</p>
          <p className="font-editorial text-3xl tabular-nums text-emerald-700 dark:text-emerald-400 mt-2">
            {summary ? summary.eligibleToday.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">Active cover confirmed</p>
        </div>
        <div className="card-base p-5">
          <p className="eyebrow">Expired / Declined</p>
          <p className="font-editorial text-3xl tabular-nums text-coral-700 dark:text-coral-400 mt-2">
            {summary ? summary.rejectedToday.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">Not eligible for billing</p>
        </div>
        <div className="card-base p-5">
          <p className="eyebrow">Pharmacy Checks</p>
          <p className="font-editorial text-3xl tabular-nums text-brand-700 dark:text-brand-300 mt-2">
            {summary ? summary.pharmacyToday.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">Drug dispensing today</p>
        </div>
      </section>

      {/* Main Verification Workspace */}
      <div className="grid lg:grid-cols-5 gap-6">
        {/* Left: Lookup Form */}
        <div className="lg:col-span-2 card-base p-6 space-y-5">
          <div>
            <p className="eyebrow">Instant Eligibility Check</p>
            <h2 className="font-editorial text-2xl text-[#0e2a2d] dark:text-white mt-0.5">
              Verify Insurance Card
            </h2>
            <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">
              Enter the Enrollee Card ID printed on the PLASCHEMA card (e.g. <span className="font-mono">PLAS-2026-100245</span>) or the enrollee&apos;s registered phone number.
            </p>
          </div>

          {error && (
            <div role="alert" className="p-3.5 rounded-xl bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 text-red-700 dark:text-red-300 text-xs">
              {error}
            </div>
          )}

          <form onSubmit={handleVerify} className="space-y-4">
            <div>
              <label htmlFor="card-query" className="block text-xs font-semibold text-[#3e5759] dark:text-[#b9d3cf] mb-1.5">
                Card Reference / Enrollee ID or Phone
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-[#556b6d] dark:text-[#94b3b0] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="card-query"
                  required
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="PLAS-2026-100245 or 0803..."
                  className="input-base pl-10 font-mono py-3"
                />
              </div>
            </div>

            <div>
              <label htmlFor="provider-service" className="block text-xs font-semibold text-[#3e5759] dark:text-[#b9d3cf] mb-1.5">
                Point of Care / Service Type
              </label>
              <select
                id="provider-service"
                value={serviceType}
                onChange={(e) => setServiceType(e.target.value)}
                className="select-base"
              >
                {SERVICE_TYPES.map((st) => (
                  <option key={st.value} value={st.value}>
                    {st.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="provider-facility" className="block text-xs font-semibold text-[#3e5759] dark:text-[#b9d3cf] mb-1.5">
                Accredited Facility / Pharmacy {lockedFacility ? '(Assigned)' : ''}
              </label>
              <input
                id="provider-facility"
                list={lockedFacility ? undefined : 'accredited-facilities-list'}
                value={facilityName}
                readOnly={Boolean(lockedFacility)}
                onChange={(e) => {
                  if (!lockedFacility) setFacilityName(e.target.value);
                }}
                placeholder="Select or enter your hospital / pharmacy…"
                className={`input-base ${lockedFacility ? 'opacity-80 cursor-not-allowed' : ''}`}
              />
              {!lockedFacility && (
                <datalist id="accredited-facilities-list">
                  {facilities.map((f) => (
                    <option key={f.id} value={`${f.name} (${f.lga})`} />
                  ))}
                </datalist>
              )}
            </div>

            <button
              type="submit"
              disabled={checking}
              className="w-full py-3 px-4 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold shadow-sm disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
            >
              <ShieldCheck className="w-4 h-4" />
              {checking ? 'Verifying against PLASCHEMA…' : 'Verify Card Eligibility'}
            </button>
          </form>
        </div>

        {/* Right: Verdict & Digital Insurance Card Preview */}
        <div className="lg:col-span-3 card-base p-6 flex flex-col justify-between">
          {!result ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-12">
              <div className="w-14 h-14 rounded-2xl bg-brand-50 dark:bg-surface-raised flex items-center justify-center mb-4">
                <ShieldCheck className="w-7 h-7 text-brand-700 dark:text-brand-300" />
              </div>
              <h3 className="font-editorial text-xl text-[#0e2a2d] dark:text-white">
                Ready for Point-of-Care Verification
              </h3>
              <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-2 max-w-md">
                Enter an enrollee&apos;s card reference on the left to confirm active coverage, check drug co-payment rules, and generate an encounter verification code for PLASCHEMA claims.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Eligibility Verdict Banner */}
              <div
                className={`p-4 rounded-2xl border flex items-start gap-3.5 ${
                  result.eligibility === 'ELIGIBLE'
                    ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-200'
                    : result.eligibility === 'EXPIRED' || result.eligibility === 'NOT_FOUND'
                      ? 'bg-red-50 dark:bg-red-500/15 border-red-200 dark:border-red-500/30 text-red-900 dark:text-red-200'
                      : 'bg-amber-50 dark:bg-amber-500/15 border-amber-200 dark:border-amber-500/30 text-amber-900 dark:text-amber-200'
                }`}
              >
                {result.eligibility === 'ELIGIBLE' ? (
                  <CheckCircle2 className="w-6 h-6 shrink-0 mt-0.5 text-emerald-700 dark:text-emerald-400" />
                ) : (
                  <ShieldAlert className="w-6 h-6 shrink-0 mt-0.5 text-red-700 dark:text-red-400" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-bold text-sm tracking-wide">
                      {result.eligibility === 'ELIGIBLE'
                        ? 'ELIGIBLE — COVERAGE ACTIVE'
                        : result.eligibility === 'EXPIRED'
                          ? 'NOT ELIGIBLE — COVERAGE EXPIRED'
                          : result.eligibility === 'PENDING_PAYMENT'
                            ? 'NOT ELIGIBLE — PENDING ACTIVATION'
                            : 'CARD REFERENCE NOT FOUND'}
                    </p>
                    <span className="font-mono text-xs font-bold px-2.5 py-1 rounded-lg bg-white/80 dark:bg-black/30">
                      {result.verificationCode}
                    </span>
                  </div>
                  <p className="text-xs mt-1 leading-relaxed">{result.reason}</p>
                </div>
              </div>

              {/* Visual PLASCHEMA Digital Insurance Card */}
              {result.enrollee && (
                <div
                  className="rounded-[22px] p-6 text-white relative overflow-hidden bg-brand-900 shadow-lg"
                  style={{
                    backgroundImage:
                      'radial-gradient(circle at 95% 110%, rgba(238,116,87,0.28), transparent 45%), radial-gradient(circle at 10% -20%, rgba(28,149,139,0.35), transparent 50%)',
                  }}
                >
                  <div className="relative z-10 flex items-start justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-coral-500 flex items-center justify-center shrink-0">
                        <Plus className="w-5 h-5 text-white stroke-[2.8]" />
                      </div>
                      <div>
                        <p className="text-[11px] uppercase tracking-[0.16em] font-semibold text-[#b5dfd8]">
                          PLASCHEMA Enrollee Card
                        </p>
                        <p className="font-mono text-sm font-bold text-white mt-0.5">
                          {result.enrollee.enrolleeId}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`px-3 py-1 rounded-full text-xs font-bold ${
                        result.enrollee.coverStatus === 'ACTIVE'
                          ? 'bg-emerald-500/25 text-emerald-100 border border-emerald-400/40'
                          : 'bg-red-500/25 text-red-100 border border-red-400/40'
                      }`}
                    >
                      {result.enrollee.coverStatus}
                    </span>
                  </div>

                  <div className="relative z-10 mt-5 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                    <div>
                      <p className="text-[11px] text-[#b5dfd8] uppercase tracking-wider">Beneficiary</p>
                      <p className="font-editorial text-2xl text-white mt-0.5">
                        {result.enrollee.fullName}
                      </p>
                      <p className="text-xs text-[#cfe3df] mt-1">
                        {result.enrollee.planType} · {result.enrollee.lga || 'Plateau State'} · {result.enrollee.phoneMasked}
                      </p>
                    </div>
                    <div className="text-left sm:text-right text-xs">
                      <p className="text-[#b5dfd8]">Valid Until</p>
                      <p className="font-mono font-bold text-sm text-white">
                        {result.enrollee.expiresAt ? result.enrollee.expiresAt.slice(0, 10) : '—'}
                      </p>
                      {result.enrollee.daysRemaining !== null && (
                        <p className="text-[11px] text-[#cfe3df]">
                          {result.enrollee.daysRemaining >= 0
                            ? `${result.enrollee.daysRemaining} days remaining`
                            : `Expired ${Math.abs(result.enrollee.daysRemaining)} days ago`}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="relative z-10 mt-5 pt-4 border-t border-white/15 flex flex-wrap items-center justify-between gap-2 text-xs text-[#cfe3df]">
                    <span className="inline-flex items-center gap-1.5">
                      <Building2 className="w-3.5 h-3.5 text-coral-400" />
                      Primary Facility: <strong className="text-white">{result.enrollee.primaryFacility || 'Any Accredited PHC'}</strong>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Pill className="w-3.5 h-3.5 text-brand-300" />
                      Drug Co-pay: <strong className="text-white">{result.enrollee.drugCopayPercent}%</strong>
                    </span>
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <p className="text-xs text-[#556b6d] dark:text-[#94b3b0]">
                  Verified {new Date(result.verifiedAt).toLocaleTimeString()} · Logged for claims audit
                </p>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(result.verificationCode);
                      setCopied(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-paper-300 dark:border-surface-border text-xs font-semibold hover:border-brand-400"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {copied ? 'Copied!' : 'Copy Code'}
                  </button>
                  <button
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Print Slip
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Recent Verification Log */}
      <section className="card-base overflow-hidden">
        <div className="px-6 py-4 border-b border-paper-200 dark:border-surface-border flex items-center justify-between">
          <div>
            <p className="eyebrow">Audit Trail</p>
            <h2 className="font-editorial text-xl text-[#0e2a2d] dark:text-white mt-0.5">
              Recent Card Verifications
            </h2>
          </div>
          <span className="text-xs text-[#556b6d] dark:text-[#94b3b0]">{log.length} recent</span>
        </div>

        {loadingLog ? (
          <div className="p-8 text-center text-sm text-[#556b6d] dark:text-[#94b3b0]">Loading verification history…</div>
        ) : log.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#556b6d] dark:text-[#94b3b0]">
            No card verifications logged yet. Every check performed by a clinic or pharmacy appears here with its claim verification code.
          </div>
        ) : (
          <div className="table-responsive">
            <table className="w-full text-sm text-left">
              <thead className="border-b border-paper-200 dark:border-surface-border bg-paper-50 dark:bg-surface-raised/50 text-[11px] uppercase tracking-wider text-[#556b6d] dark:text-[#94b3b0]">
                <tr>
                  <th className="px-5 py-3 font-semibold">Code</th>
                  <th className="px-5 py-3 font-semibold">Enrollee &amp; Card ID</th>
                  <th className="px-5 py-3 font-semibold">Facility</th>
                  <th className="px-5 py-3 font-semibold">Service</th>
                  <th className="px-5 py-3 font-semibold">Verdict</th>
                  <th className="px-5 py-3 font-semibold text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200 dark:divide-surface-border">
                {log.map((row) => (
                  <tr key={row.verificationCode + row.verifiedAt} className="hover:bg-paper-50 dark:hover:bg-surface-raised/40">
                    <td className="px-5 py-3.5 font-mono text-xs font-semibold text-brand-700 dark:text-brand-300 whitespace-nowrap">
                      {row.verificationCode}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <p className="font-semibold text-[#0e2a2d] dark:text-white">{row.enrolleeName}</p>
                      <p className="font-mono text-[11px] text-[#556b6d] dark:text-[#94b3b0]">{row.enrolleeId}</p>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-[#3e5759] dark:text-[#b9d3cf] whitespace-nowrap">{row.facilityName}</td>
                    <td className="px-5 py-3.5 text-xs capitalize text-[#3e5759] dark:text-[#b9d3cf] whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5">
                        {row.serviceType === 'pharmacy' ? (
                          <Pill className="w-3.5 h-3.5 text-brand-700 dark:text-brand-300 shrink-0" />
                        ) : (
                          <Stethoscope className="w-3.5 h-3.5 text-brand-700 dark:text-brand-300 shrink-0" />
                        )}
                        {row.serviceType}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <span className={eligibilityBadge(row.eligibility)}>
                        {row.eligibility === 'ELIGIBLE' && <CheckCircle2 className="w-3 h-3 shrink-0" />}
                        {row.eligibility === 'EXPIRED' && <XCircle className="w-3 h-3 shrink-0" />}
                        {row.eligibility === 'PENDING_PAYMENT' && <Clock className="w-3 h-3 shrink-0" />}
                        <span>{row.eligibility}</span>
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right text-xs text-[#556b6d] dark:text-[#94b3b0] tabular-nums whitespace-nowrap">
                      {new Date(row.verifiedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
