'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { API_URL, api, apiFetch } from '@/lib/api';
import { RoleNotice } from '@/components/RoleNotice';
import { PlaschemaLogo } from '@/components/PlaschemaLogo';
import {
  UserCheck,
  RefreshCw,
  Search,
  Bell,
  Clock,
  CheckCircle2,
  AlertTriangle,
  X,
  CreditCard,
  Printer,
  Plus,
  Building2,
  ClipboardCheck,
  Edit3,
  XCircle,
  Check,
} from 'lucide-react';

interface EnrolmentItem {
  contactId: string;
  isRegistryRecord?: boolean;
  scheme?: string;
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

interface EnrolmentSummary {
  totalEnrollees: number;
  activeCount: number;
  pendingCount: number;
  expiringSoonCount: number;
  expiredCount: number;
  remindersSentCount: number;
  renewalComplianceRate: number | null;
  registryTotal?: number;
  byScheme?: Record<string, number>;
}

export default function EnrolmentsPage() {
  const [tab, setTab] = useState<'all' | 'renewals' | 'registry'>('all');
  const [scheme, setScheme] = useState<'ALL' | 'BHCPF' | 'FORMAL' | 'EQUITY' | 'INFORMAL'>('ALL');
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<{ page: number; limit: number; total: number; totalPages: number } | null>(null);
  const [search, setSearch] = useState('');
  const [summary, setSummary] = useState<EnrolmentSummary | null>(null);
  const [items, setItems] = useState<EnrolmentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const [facilities, setFacilities] = useState<Array<{ id: string; name: string; lga: string }>>([]);
  const [assignModal, setAssignModal] = useState<{ contactId: string; fullName: string; lga: string | null; current: string } | null>(null);
  const [selectedFacility, setSelectedFacility] = useState('');
  const [reviewModal, setReviewModal] = useState<EnrolmentItem | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [cardModal, setCardModal] = useState<{
    enrolleeId: string;
    fullName: string;
    phoneNumber: string;
    lga: string | null;
    planType: string;
    primaryFacility: string | null;
    coverStatus: string;
    effectiveFrom: string | null;
    expiresAt: string | null;
    helpline: string;
    photoUrl?: string | null;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (tab === 'renewals') params.set('tab', 'renewals');
      if (tab === 'registry') {
        params.set('tab', 'registry');
        if (scheme !== 'ALL') params.set('scheme', scheme);
        params.set('page', String(page));
        params.set('limit', '50');
      }
      if (search.trim()) params.set('search', search.trim());
      const res = await apiFetch(`${API_URL}/api/enrolments?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setSummary(data.summary ?? null);
      setPagination(data.pagination ?? null);
      setItems(Array.isArray(data.enrolments) ? data.enrolments : []);
    } catch (e: any) {
      setError(e?.message || 'Could not load enrolments.');
    } finally {
      setLoading(false);
    }
  }, [tab, scheme, page, search]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    api.catalogue
      .listLocations()
      .then((locs) => {
        if (Array.isArray(locs)) setFacilities(locs);
      })
      .catch(() => {});
  }, []);

  const saveFacilityAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignModal || !selectedFacility.trim()) return;
    setBusyId(assignModal.contactId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(`${API_URL}/api/enrolments/${assignModal.contactId}/facility`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ facilityName: selectedFacility.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      setNotice(`Assigned ${data.primaryFacility} to ${assignModal.fullName}.`);
      setAssignModal(null);
      await load();
    } catch (err: any) {
      setError(err?.message || 'Could not assign primary facility.');
    } finally {
      setBusyId(null);
    }
  };

  const sendReminder = async (contactId: string, fullName: string) => {
    setBusyId(contactId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(`${API_URL}/api/enrolments/${contactId}/renewal-reminder`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      setNotice(
        data.channel === 'whatsapp'
          ? `WhatsApp renewal reminder sent to ${fullName}.`
          : `Renewal reminder logged for ${fullName} (connect WhatsApp in Settings for automatic delivery).`
      );
      await load();
    } catch (e: any) {
      setError(e?.message || 'Could not send renewal reminder.');
    } finally {
      setBusyId(null);
    }
  };

  const openCard = async (contactId: string) => {
    setBusyId(contactId);
    setError(null);
    try {
      const res = await apiFetch(`${API_URL}/api/enrolments/${contactId}/card`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      const match = items.find((i) => i.contactId === contactId);
      setCardModal({ ...data, photoUrl: match?.photoUrl ?? null });
      await load();
    } catch (e: any) {
      setError(e?.message || 'Could not load insurance card.');
    } finally {
      setBusyId(null);
    }
  };

  const submitReview = async (decision: 'APPROVE' | 'ALLOW_UPDATE' | 'DECLINE') => {
    if (!reviewModal) return;
    setBusyId(reviewModal.contactId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(`${API_URL}/api/enrolments/${reviewModal.contactId}/review`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, note: reviewNote.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      const label =
        decision === 'APPROVE'
          ? 'Approved'
          : decision === 'ALLOW_UPDATE'
            ? 'Opened for update'
            : 'Declined';
      setNotice(`${label} enrollment for ${reviewModal.fullName}.`);
      setReviewModal(null);
      setReviewNote('');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Could not save enrollment review.');
    } finally {
      setBusyId(null);
    }
  };

  const runSweep = async () => {
    setSweeping(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(`${API_URL}/api/enrolments/renewals/sweep`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      setNotice(`Renewal sweep finished: checked ${data.checked} expiring records, sent ${data.sent} reminder(s).`);
      await load();
    } catch (e: any) {
      setError(e?.message || 'Renewal sweep failed.');
    } finally {
      setSweeping(false);
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      <RoleNotice path="/enrolments" />

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Enrollees · Onboarding &amp; Continuity</p>
          <h1 className="font-editorial text-[32px] leading-tight text-[#0e2a2d] dark:text-white mt-1">
            Enrolments &amp; Renewals
          </h1>
          <p className="text-sm text-[#3e5759] dark:text-[#94b3b0] mt-1">
            Track digital enrolments, monitor coverage expiry across Plateau State, and send proactive renewal reminders.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-semibold border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-[#dcebe8] hover:border-brand-300 dark:hover:border-brand-600 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            onClick={() => void runSweep()}
            disabled={sweeping}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-700 text-white shadow-sm disabled:opacity-50 transition-colors"
          >
            <Bell className="w-3.5 h-3.5" />
            {sweeping ? 'Running sweep…' : 'Run Renewal Sweep'}
          </button>
        </div>
      </header>

      {error && (
        <div role="alert" className="p-4 rounded-2xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-300 text-xs flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-4 rounded-2xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 text-xs flex items-center justify-between gap-2.5">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {notice}
          </span>
          <button onClick={() => setNotice(null)} aria-label="Dismiss notice">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Summary */}
      <section aria-label="Enrolment summary" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="card-base p-5">
          <p className="eyebrow">Active Enrollees</p>
          <p className="font-editorial text-3xl tabular-nums text-[#0e2a2d] dark:text-white mt-2">
            {summary ? summary.activeCount.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">
            {summary ? `${summary.pendingCount} pending onboarding` : 'Coverage active'}
          </p>
        </div>
        <div className="card-base p-5">
          <p className="eyebrow">Expiring Within 30d</p>
          <p className="font-editorial text-3xl tabular-nums text-amber-700 dark:text-amber-400 mt-2">
            {summary ? summary.expiringSoonCount.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">
            {summary ? `${summary.expiredCount} expired` : 'Renewal window'}
          </p>
        </div>
        <div className="card-base p-5">
          <p className="eyebrow">Renewal Compliance</p>
          <p className="font-editorial text-3xl tabular-nums text-brand-700 dark:text-brand-300 mt-2">
            {summary?.renewalComplianceRate !== null && summary?.renewalComplianceRate !== undefined
              ? `${summary.renewalComplianceRate}%`
              : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">Active before expiration</p>
        </div>
        <div className="card-base p-5">
          <p className="eyebrow">Reminders Sent</p>
          <p className="font-editorial text-3xl tabular-nums text-[#0e2a2d] dark:text-white mt-2">
            {summary ? summary.remindersSentCount.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">Automated &amp; manual</p>
        </div>
      </section>

      {/* Tabs & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap p-1 rounded-xl bg-paper-200 dark:bg-surface-raised">
          <button
            onClick={() => { setTab('all'); setPage(1); }}
            className={`whitespace-nowrap px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              tab === 'all'
                ? 'bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-white shadow-sm'
                : 'text-[#556b6d] dark:text-[#94b3b0] hover:text-[#0e2a2d] dark:hover:text-white'
            }`}
          >
            Self-Service &amp; Review
          </button>
          <button
            onClick={() => { setTab('registry'); setPage(1); }}
            className={`whitespace-nowrap px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              tab === 'registry'
                ? 'bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-white shadow-sm'
                : 'text-[#556b6d] dark:text-[#94b3b0] hover:text-[#0e2a2d] dark:hover:text-white'
            }`}
          >
            Enrollee Registry{summary?.registryTotal ? ` (${summary.registryTotal.toLocaleString()})` : ''}
          </button>
          <button
            onClick={() => { setTab('renewals'); setPage(1); }}
            className={`whitespace-nowrap px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              tab === 'renewals'
                ? 'bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-white shadow-sm'
                : 'text-[#556b6d] dark:text-[#94b3b0] hover:text-[#0e2a2d] dark:hover:text-white'
            }`}
          >
            Expiring &amp; Renewals
          </button>
        </div>

        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-[#556b6d] dark:text-[#94b3b0] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search name, Enrollment ID, phone, NIN, LGA…"
            className="input-base pl-10"
          />
        </div>
      </div>

      {tab === 'registry' && (
        <div className="flex flex-wrap items-center gap-2">
          {([
            ['ALL', 'All Schemes', summary?.registryTotal],
            ['BHCPF', 'BHCPF', summary?.byScheme?.BHCPF],
            ['FORMAL', 'Formal Sector', summary?.byScheme?.FORMAL],
            ['EQUITY', 'Equity Program', summary?.byScheme?.EQUITY],
            ['INFORMAL', 'Informal Sector', summary?.byScheme?.INFORMAL],
          ] as const).map(([key, label, count]) => (
            <button
              key={key}
              onClick={() => { setScheme(key); setPage(1); }}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                scheme === key
                  ? 'bg-brand-600 text-white border-brand-600'
                  : 'bg-white dark:bg-surface-card text-[#3e5759] dark:text-[#b9d3cf] border-paper-300 dark:border-surface-border hover:border-brand-400'
              }`}
            >
              {label}{typeof count === 'number' ? ` (${count.toLocaleString()})` : ''}
            </button>
          ))}
        </div>
      )}

      {/* Table */}
      <div className="card-base overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-[#556b6d] dark:text-[#94b3b0]">Loading enrolments…</div>
        ) : items.length === 0 ? (
          <div className="p-12 text-center">
            <div className="w-12 h-12 rounded-2xl bg-brand-50 dark:bg-surface-raised flex items-center justify-center mx-auto mb-3">
              <UserCheck className="w-6 h-6 text-brand-700 dark:text-brand-300" />
            </div>
            <p className="text-sm font-semibold text-[#0e2a2d] dark:text-white">
              {tab === 'renewals' ? 'No enrolments expiring within 30 days' : 'No enrolment applications recorded yet'}
            </p>
            <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1 max-w-md mx-auto">
              Enrolments created via the helpline, WhatsApp, or the self-service portal appear here with automatic renewal tracking.
            </p>
          </div>
        ) : (
          <div className="table-responsive">
            <table className="w-full text-sm text-left">
              <thead className="border-b border-paper-200 dark:border-surface-border bg-paper-50 dark:bg-surface-raised/50 text-[11px] uppercase tracking-wider text-[#556b6d] dark:text-[#94b3b0]">
                <tr>
                  <th className="px-5 py-3.5 font-semibold">Enrollee</th>
                  <th className="px-5 py-3.5 font-semibold">Plan / ID</th>
                  <th className="px-5 py-3.5 font-semibold">Facility of Choice</th>
                  <th className="px-5 py-3.5 font-semibold">Coverage / Review</th>
                  <th className="px-5 py-3.5 font-semibold">Expiry</th>
                  <th className="px-5 py-3.5 font-semibold">Reminders</th>
                  <th className="px-5 py-3.5 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200 dark:divide-surface-border">
                {items.map((item) => {
                  const isExpiring = item.daysToExpiry !== null && item.daysToExpiry <= 30;
                  return (
                    <tr key={item.contactId} className="hover:bg-paper-50 dark:hover:bg-surface-raised/40">
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2.5">
                          {item.photoUrl ? (
                            <img
                              src={item.photoUrl}
                              alt={item.fullName}
                              className="w-8 h-8 rounded-full object-cover border border-paper-300 dark:border-surface-border shrink-0"
                            />
                          ) : null}
                          <div>
                            <p className="font-semibold text-[#0e2a2d] dark:text-white">
                              {item.title ? `${item.title} ` : ''}{item.fullName}
                            </p>
                            <p className="text-xs text-[#556b6d] dark:text-[#94b3b0]">
                              {item.phoneNumber}{item.lga ? ` · ${item.lga}` : ''}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <p className="text-xs font-medium text-[#0e2a2d] dark:text-white">{item.planType}</p>
                        {item.enrolleeId && (
                          <p className="font-mono text-[11px] text-brand-700 dark:text-brand-300 mt-0.5">{item.enrolleeId}</p>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-[#3e5759] dark:text-[#b9d3cf]">
                            {item.primaryFacility || 'Unassigned'}
                          </span>
                          <button
                            onClick={() => {
                              setAssignModal({
                                contactId: item.contactId,
                                fullName: item.fullName,
                                lga: item.lga,
                                current: item.primaryFacility || '',
                              });
                              setSelectedFacility(item.primaryFacility || '');
                            }}
                            className="text-[11px] font-semibold text-brand-700 dark:text-brand-300 hover:underline shrink-0"
                          >
                            {item.primaryFacility ? 'Change' : 'Assign'}
                          </button>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex flex-col items-start gap-1">
                          <span
                            className={
                              item.coverStatus === 'ACTIVE'
                                ? 'badge-green'
                                : item.coverStatus === 'EXPIRED'
                                  ? 'badge-red'
                                  : 'badge-amber'
                            }
                          >
                            {item.coverStatus}
                          </span>
                          {item.enrollmentStatus && item.enrollmentStatus !== item.coverStatus && (
                            <span className="text-[10.5px] font-medium text-[#556b6d] dark:text-[#94b3b0]">
                              {item.enrollmentStatus.replace(/_/g, ' ')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-xs">
                        {item.expiresAt ? (
                          <div>
                            <p className="font-mono text-[#0e2a2d] dark:text-white">{item.expiresAt.slice(0, 10)}</p>
                            {item.daysToExpiry !== null && (
                              <p
                                className={`text-[11px] mt-0.5 ${
                                  item.daysToExpiry < 0
                                    ? 'text-red-700 dark:text-red-400 font-semibold'
                                    : isExpiring
                                      ? 'text-amber-700 dark:text-amber-400 font-semibold'
                                      : 'text-[#556b6d] dark:text-[#94b3b0]'
                                }`}
                              >
                                {item.daysToExpiry < 0
                                  ? `Expired ${Math.abs(item.daysToExpiry)}d ago`
                                  : `In ${item.daysToExpiry}d`}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#556b6d] dark:text-[#94b3b0]">—</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-xs text-[#556b6d] dark:text-[#94b3b0]">
                        {item.renewalRemindersSent > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" /> {item.renewalRemindersSent} sent
                          </span>
                        ) : (
                          'None'
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-right whitespace-nowrap space-x-2">
                        {item.isRegistryRecord ? (
                          <span className="badge-slate">Registry Record</span>
                        ) : (
                          <>
                            <button
                              onClick={() => {
                                setReviewModal(item);
                                setReviewNote('');
                              }}
                              disabled={busyId === item.contactId}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-brand-300 dark:border-brand-700 bg-brand-50/70 dark:bg-brand-950/40 text-xs font-semibold text-brand-800 dark:text-brand-200 hover:bg-brand-100 dark:hover:bg-brand-900/50 disabled:opacity-50"
                            >
                              <ClipboardCheck className="w-3.5 h-3.5" />
                              Review
                            </button>
                            <button
                              onClick={() => void openCard(item.contactId)}
                              disabled={busyId === item.contactId}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-paper-300 dark:border-surface-border text-xs font-semibold text-[#0e2a2d] dark:text-[#dcebe8] hover:border-brand-400 disabled:opacity-50"
                            >
                              <CreditCard className="w-3.5 h-3.5" />
                              ID Card
                            </button>
                            <button
                              onClick={() => void sendReminder(item.contactId, item.fullName)}
                              disabled={busyId === item.contactId}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-50 dark:bg-surface-raised text-brand-800 dark:text-brand-200 text-xs font-semibold hover:bg-brand-100 dark:hover:bg-surface-border disabled:opacity-50"
                            >
                              <Bell className="w-3.5 h-3.5" />
                              {busyId === item.contactId ? 'Sending…' : 'Send Reminder'}
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {tab === 'registry' && pagination && (
              <div className="px-5 py-3.5 border-t border-paper-200 dark:border-surface-border flex flex-wrap items-center justify-between gap-3 text-xs text-[#556b6d] dark:text-[#94b3b0]">
                <span>
                  Showing page <strong>{pagination.page.toLocaleString()}</strong> of{' '}
                  <strong>{pagination.totalPages.toLocaleString()}</strong> ({pagination.total.toLocaleString()} matching records)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    disabled={page <= 1 || loading}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1.5 rounded-lg border border-paper-300 dark:border-surface-border font-semibold disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    disabled={page >= pagination.totalPages || loading}
                    onClick={() => setPage((p) => p + 1)}
                    className="px-3 py-1.5 rounded-lg border border-paper-300 dark:border-surface-border font-semibold disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Individual Enrollment Review Modal */}
      {reviewModal && (
        <div className="fixed inset-0 z-50 bg-[#082c2e]/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="card-base w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-paper-200 dark:border-surface-border pb-4">
              <div>
                <p className="eyebrow">View Individual Enrollment</p>
                <h2 className="font-editorial text-2xl text-[#0e2a2d] dark:text-white mt-0.5">
                  {reviewModal.title ? `${reviewModal.title} ` : ''}{reviewModal.fullName}
                </h2>
                <div className="flex flex-wrap items-center gap-2 mt-1.5">
                  <span className="font-mono text-xs font-semibold text-brand-700 dark:text-brand-300">
                    Enrollment ID: {reviewModal.enrolleeId || 'Pending'}
                  </span>
                  <span
                    className={
                      reviewModal.enrollmentStatus === 'APPROVED' || reviewModal.coverStatus === 'ACTIVE'
                        ? 'badge-green'
                        : reviewModal.enrollmentStatus === 'DECLINED'
                          ? 'badge-red'
                          : 'badge-amber'
                    }
                  >
                    {reviewModal.enrollmentStatus.replace(/_/g, ' ')}
                  </span>
                </div>
              </div>
              <button
                onClick={() => setReviewModal(null)}
                aria-label="Close review modal"
                className="p-1.5 rounded-lg hover:bg-paper-200 dark:hover:bg-surface-raised"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Photos: Passport & ID Document */}
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="p-3.5 rounded-xl bg-paper-50 dark:bg-surface-raised border border-paper-200 dark:border-surface-border space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556b6d] dark:text-[#94b3b0]">
                  Passport Photo
                </p>
                <div className="w-full h-36 rounded-lg bg-white dark:bg-surface-card border border-paper-200 dark:border-surface-border flex items-center justify-center overflow-hidden">
                  {reviewModal.photoUrl ? (
                    <img src={reviewModal.photoUrl} alt="Passport" className="w-full h-full object-contain" />
                  ) : (
                    <span className="text-xs text-[#556b6d] dark:text-[#94b3b0]">No passport photo uploaded</span>
                  )}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-paper-50 dark:bg-surface-raised border border-paper-200 dark:border-surface-border space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#556b6d] dark:text-[#94b3b0]">
                  ID Document ({reviewModal.idType || 'Not specified'})
                </p>
                <div className="w-full h-36 rounded-lg bg-white dark:bg-surface-card border border-paper-200 dark:border-surface-border flex items-center justify-center overflow-hidden">
                  {reviewModal.idDocumentUrl ? (
                    <img src={reviewModal.idDocumentUrl} alt="ID Document" className="w-full h-full object-contain" />
                  ) : (
                    <span className="text-xs text-[#556b6d] dark:text-[#94b3b0]">No ID document uploaded</span>
                  )}
                </div>
              </div>
            </div>

            {/* Structured Sections */}
            <div className="grid sm:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-xl bg-paper-50 dark:bg-surface-raised border border-paper-200 dark:border-surface-border space-y-1.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-brand-700 dark:text-brand-300 mb-2">
                  Facility &amp; Plan Details
                </p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">Facility of Choice:</span> <strong>{reviewModal.primaryFacility || 'Not selected'}</strong></p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">LGA:</span> {reviewModal.lga || '—'}</p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">HMO:</span> {reviewModal.hmo || 'PLASCHEMA'}</p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">Plan:</span> {reviewModal.planType}</p>
              </div>

              <div className="p-4 rounded-xl bg-paper-50 dark:bg-surface-raised border border-paper-200 dark:border-surface-border space-y-1.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-brand-700 dark:text-brand-300 mb-2">
                  Personal &amp; ID Details
                </p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">Gender / Marital:</span> {reviewModal.gender || '—'} · {reviewModal.maritalStatus || '—'}</p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">Date of Birth:</span> {reviewModal.dateOfBirth || '—'}</p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">Phone / Email:</span> {reviewModal.phoneNumber}{reviewModal.email ? ` · ${reviewModal.email}` : ''}</p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">ID:</span> {reviewModal.idType || '—'}{reviewModal.idNumber ? ` (${reviewModal.idNumber})` : ''}</p>
              </div>

              <div className="p-4 rounded-xl bg-paper-50 dark:bg-surface-raised border border-paper-200 dark:border-surface-border space-y-1.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-brand-700 dark:text-brand-300 mb-2">
                  Medical &amp; Residence
                </p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">Blood Group / Genotype:</span> {reviewModal.bloodGroup || '—'} / {reviewModal.genotype || '—'}</p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">Address:</span> {reviewModal.residentialAddress || '—'}</p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">State / LGA of Residence:</span> {reviewModal.stateOfResidence || 'Plateau'} · {reviewModal.lgaOfResidence || reviewModal.lga || '—'}</p>
              </div>

              <div className="p-4 rounded-xl bg-paper-50 dark:bg-surface-raised border border-paper-200 dark:border-surface-border space-y-1.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-brand-700 dark:text-brand-300 mb-2">
                  Next of Kin Details
                </p>
                <p>
                  <span className="text-[#556b6d] dark:text-[#94b3b0]">Name:</span>{' '}
                  {reviewModal.nextOfKin
                    ? [reviewModal.nextOfKin.firstName, reviewModal.nextOfKin.middleName, reviewModal.nextOfKin.lastName].filter(Boolean).join(' ') || '—'
                    : '—'}
                </p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">Emergency Phone:</span> {reviewModal.nextOfKin?.phoneNumber || '—'}</p>
                <p><span className="text-[#556b6d] dark:text-[#94b3b0]">Relationship:</span> {reviewModal.nextOfKin?.relationship || '—'}</p>
              </div>
            </div>

            <div>
              <label htmlFor="review-note" className="block text-xs font-semibold text-[#3e5759] dark:text-[#b9d3cf] mb-1">
                Reviewer Note (optional)
              </label>
              <input
                id="review-note"
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
                placeholder="Reason for approval, requested update, or decline…"
                className="input-base"
              />
            </div>

            <div className="grid grid-cols-3 gap-3 pt-2 border-t border-paper-200 dark:border-surface-border">
              <button
                type="button"
                disabled={busyId === reviewModal.contactId}
                onClick={() => void submitReview('APPROVE')}
                className="inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50 transition-colors"
              >
                <Check className="w-4 h-4" />
                Approve
              </button>
              <button
                type="button"
                disabled={busyId === reviewModal.contactId}
                onClick={() => void submitReview('ALLOW_UPDATE')}
                className="inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-xl bg-slate-600 hover:bg-slate-700 text-white text-xs font-semibold disabled:opacity-50 transition-colors"
              >
                <Edit3 className="w-4 h-4" />
                Allow Update
              </button>
              <button
                type="button"
                disabled={busyId === reviewModal.contactId}
                onClick={() => void submitReview('DECLINE')}
                className="inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-50 transition-colors"
              >
                <XCircle className="w-4 h-4" />
                Decline
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Assign Primary Facility Modal */}
      {assignModal && (
        <div className="fixed inset-0 z-50 bg-[#082c2e]/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="card-base w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="eyebrow">PLASCHEMA Facility Assignment</p>
                <h2 className="font-editorial text-2xl text-[#0e2a2d] dark:text-white mt-0.5">
                  Assign Primary Facility
                </h2>
              </div>
              <button onClick={() => setAssignModal(null)} aria-label="Close modal" className="p-1.5 rounded-lg hover:bg-paper-200 dark:hover:bg-surface-raised">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#556b6d] dark:text-[#94b3b0]">
              Assigning primary accredited healthcare facility for <strong>{assignModal.fullName}</strong>
              {assignModal.lga ? ` (${assignModal.lga} LGA)` : ''}.
            </p>
            <form onSubmit={saveFacilityAssignment} className="space-y-4">
              <div>
                <label htmlFor="assign-fac" className="block text-xs font-semibold text-[#3e5759] dark:text-[#b9d3cf] mb-1">
                  Accredited Facility
                </label>
                <input
                  id="assign-fac"
                  list="plaschema-assign-facilities"
                  required
                  value={selectedFacility}
                  onChange={(e) => setSelectedFacility(e.target.value)}
                  placeholder="Select or enter accredited PHC / hospital…"
                  className="input-base"
                />
                <datalist id="plaschema-assign-facilities">
                  {facilities.map((f) => (
                    <option key={f.id} value={`${f.name} (${f.lga})`} />
                  ))}
                </datalist>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAssignModal(null)}
                  className="px-4 py-2 rounded-xl border border-paper-300 dark:border-surface-border text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyId === assignModal.contactId}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  <Building2 className="w-3.5 h-3.5" />
                  Save Assignment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Digital Insurance Card Modal */}
      {cardModal && (
        <div className="fixed inset-0 z-50 bg-[#082c2e]/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="card-base w-full max-w-md p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <p className="eyebrow">Digital Insurance Card</p>
                <h2 className="font-editorial text-2xl text-[#0e2a2d] dark:text-white mt-0.5">
                  Enrollee ID Card
                </h2>
              </div>
              <button onClick={() => setCardModal(null)} aria-label="Close card" className="p-1.5 rounded-lg hover:bg-paper-200 dark:hover:bg-surface-raised">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-[20px] p-6 text-white bg-brand-900 border border-brand-800 shadow-sm space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <PlaschemaLogo size="sm" surface="crest" />
                  <div>
                    <p className="text-[10.5px] uppercase tracking-[0.16em] text-[#b5dfd8] font-semibold">PLASCHEMA</p>
                    <p className="font-mono text-sm font-bold">{cardModal.enrolleeId}</p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-white/15">
                  {cardModal.coverStatus}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] text-[#b5dfd8] uppercase">Beneficiary</p>
                  <p className="font-editorial text-2xl">{cardModal.fullName}</p>
                  <p className="text-xs text-[#cfe3df] mt-0.5">{cardModal.planType} · {cardModal.lga || 'Plateau State'}</p>
                </div>
                {cardModal.photoUrl && (
                  <img
                    src={cardModal.photoUrl}
                    alt={cardModal.fullName}
                    className="w-16 h-16 rounded-xl object-cover border-2 border-white/30 shrink-0"
                  />
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 pt-3 border-t border-white/15 text-xs">
                <div>
                  <p className="text-[#b5dfd8]">Valid From</p>
                  <p className="font-mono font-semibold">{cardModal.effectiveFrom || '—'}</p>
                </div>
                <div className="text-right">
                  <p className="text-[#b5dfd8]">Expires</p>
                  <p className="font-mono font-semibold">{cardModal.expiresAt ? cardModal.expiresAt.slice(0, 10) : '—'}</p>
                </div>
              </div>
              <p className="text-[11px] text-[#b5dfd8]">
                Verify at any accredited clinic or pharmacy using Card ID <strong>{cardModal.enrolleeId}</strong> · Helpline {cardModal.helpline}
              </p>
            </div>

            <div className="flex justify-end gap-2">
              <button
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
              >
                <Printer className="w-3.5 h-3.5" /> Print / Save Card
              </button>
              <button
                onClick={() => setCardModal(null)}
                className="px-4 py-2 rounded-xl border border-paper-300 dark:border-surface-border text-xs font-semibold"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
