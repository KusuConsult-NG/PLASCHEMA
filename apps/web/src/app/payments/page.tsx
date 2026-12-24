'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { API_URL, apiFetch } from '@/lib/api';
import { RoleNotice } from '@/components/RoleNotice';
import {
  CreditCard,
  RefreshCw,
  Search,
  CheckCircle2,
  Clock,
  XCircle,
  FileText,
  Plus,
  Copy,
  Printer,
  X,
  ExternalLink,
  AlertTriangle,
} from 'lucide-react';

interface PaymentRow {
  contactId: string;
  fullName: string;
  phoneNumber: string;
  email: string | null;
  lga: string | null;
  reference: string;
  receiptNumber: string | null;
  status: string;
  amountNaira: number;
  currency: string;
  planType: string;
  provider: string;
  channel: string | null;
  paymentUrl: string | null;
  enrolleeId: string | null;
  initiatedAt: string;
  paidAt: string | null;
  receiptIssuedAt: string | null;
}

interface PaymentSummary {
  totalCollectedNaira: number;
  paidCount: number;
  pendingCount: number;
  failedCount: number;
  totalCount: number;
}

interface ReceiptData {
  receiptNumber: string;
  reference: string;
  status: string;
  enrolleeName: string;
  phoneNumber: string;
  email: string | null;
  lga: string | null;
  enrolleeId: string | null;
  planType: string;
  amountNaira: number;
  currency: string;
  provider: string;
  channel: string;
  paidAt: string | null;
  issuedAt: string;
  coverStatus: string;
  expiresAt: string | null;
}

export default function PaymentsPage() {
  const [summary, setSummary] = useState<PaymentSummary | null>(null);
  const [rows, setRows] = useState<PaymentRow[]>([]);
  const [contacts, setContacts] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyRef, setBusyRef] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Receipt modal
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);

  // New Payment Link modal
  const [showInitiate, setShowInitiate] = useState(false);
  const [contactId, setContactId] = useState('');
  const [planType, setPlanType] = useState('Informal Sector (Individual)');
  const [amountNaira, setAmountNaira] = useState('12000');
  const [initiating, setInitiating] = useState(false);
  const [generatedLink, setGeneratedLink] = useState<{ url: string; reference: string; amountNaira: number } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      if (search.trim()) params.set('search', search.trim());
      const res = await apiFetch(`${API_URL}/api/payments?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setSummary(data.summary ?? null);
      setRows(Array.isArray(data.transactions) ? data.transactions : []);
    } catch (e: any) {
      setError(e?.message || 'Could not load payment records.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  useEffect(() => {
    void load();
  }, [load]);

  const openInitiateModal = async () => {
    setShowInitiate(true);
    setGeneratedLink(null);
    try {
      const res = await apiFetch(`${API_URL}/api/crm/contacts?limit=100`);
      if (res.ok) {
        const data = await res.json();
        setContacts(Array.isArray(data) ? data : data?.data ?? data?.contacts ?? []);
      }
    } catch {
      /* ignore */
    }
  };

  const handlePlanChange = (plan: string) => {
    setPlanType(plan);
    if (plan.toLowerCase().includes('family')) setAmountNaira('50000');
    else if (plan.toLowerCase().includes('individual')) setAmountNaira('12000');
    else setAmountNaira('0');
  };

  const handleInitiate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactId) return;
    setInitiating(true);
    setError(null);
    try {
      const res = await apiFetch(`${API_URL}/api/payments/initiate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contactId,
          planType,
          amountNaira: Number(amountNaira) || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      if (data.ok && data.paymentUrl) {
        setGeneratedLink({ url: data.paymentUrl, reference: data.reference, amountNaira: data.amountNaira });
        setNotice(`Payment link generated (${data.reference}).`);
        void load();
      } else if (data.noPaymentRequired) {
        setNotice('This plan requires no online payment (Equity/BHCPF or payroll-deducted Formal Sector).');
        setShowInitiate(false);
      } else {
        setError(data.reason || 'Payment provider is not configured on this server yet.');
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to generate payment link.');
    } finally {
      setInitiating(false);
    }
  };

  const handleVerify = async (reference: string) => {
    setBusyRef(reference);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(`${API_URL}/api/payments/status/${encodeURIComponent(reference)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      setNotice(
        data.status === 'PAID'
          ? `Payment ${reference} confirmed PAID. Enrollee record updated.`
          : `Payment ${reference} status: ${data.status || 'PENDING'}.`
      );
      await load();
    } catch (e: any) {
      setError(e?.message || 'Could not verify payment status.');
    } finally {
      setBusyRef(null);
    }
  };

  const handleOpenReceipt = async (reference: string) => {
    setBusyRef(reference);
    setError(null);
    try {
      const res = await apiFetch(`${API_URL}/api/payments/${encodeURIComponent(reference)}/receipt`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      setReceipt(data);
    } catch (e: any) {
      setError(e?.message || 'Could not load receipt.');
    } finally {
      setBusyRef(null);
    }
  };

  const statusBadge = (status: string) => {
    if (status === 'PAID') return 'badge-green';
    if (status === 'FAILED' || status === 'ABANDONED') return 'badge-red';
    return 'badge-amber';
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      <RoleNotice path="/payments" />

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Enrollees · Digital Payments</p>
          <h1 className="font-editorial text-[32px] leading-tight text-[#0e2a2d] dark:text-white mt-1">
            Payments &amp; Revenue
          </h1>
          <p className="text-sm text-[#3e5759] dark:text-[#94b3b0] mt-1">
            Track registration and renewal payments, verify Paystack transactions, and issue electronic receipts.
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
            onClick={openInitiateModal}
            className="whitespace-nowrap inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-700 text-white shadow-sm transition-colors"
          >
            <Plus className="w-4 h-4" />
            Generate Payment Link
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

      {/* Summary KPI Cards */}
      <section aria-label="Payment summary" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="card-base p-5">
          <p className="eyebrow">Total Collected</p>
          <p className="font-editorial text-3xl tabular-nums text-[#0e2a2d] dark:text-white mt-2">
            {summary ? `₦${summary.totalCollectedNaira.toLocaleString()}` : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">Confirmed scheme payments</p>
        </div>
        <div className="card-base p-5">
          <p className="eyebrow">Successful</p>
          <p className="font-editorial text-3xl tabular-nums text-emerald-700 dark:text-emerald-400 mt-2">
            {summary ? summary.paidCount.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">Receipts issued</p>
        </div>
        <div className="card-base p-5">
          <p className="eyebrow">Pending</p>
          <p className="font-editorial text-3xl tabular-nums text-amber-700 dark:text-amber-400 mt-2">
            {summary ? summary.pendingCount.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">Awaiting checkout</p>
        </div>
        <div className="card-base p-5">
          <p className="eyebrow">Failed / Abandoned</p>
          <p className="font-editorial text-3xl tabular-nums text-[#0e2a2d] dark:text-white mt-2">
            {summary ? summary.failedCount.toLocaleString() : '—'}
          </p>
          <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">Require follow-up</p>
        </div>
      </section>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-[#556b6d] dark:text-[#94b3b0] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search enrollee, reference, receipt, or plan…"
            className="input-base pl-10"
          />
        </div>
        <div className="flex p-1 rounded-xl bg-paper-200 dark:bg-surface-raised">
          {['ALL', 'PAID', 'PENDING', 'FAILED'].map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                statusFilter === st
                  ? 'bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-white shadow-sm'
                  : 'text-[#556b6d] dark:text-[#94b3b0] hover:text-[#0e2a2d] dark:hover:text-white'
              }`}
            >
              {st === 'ALL' ? 'All' : st.charAt(0) + st.slice(1).toLowerCase()}
            </button>
          ))}
        </div>
      </div>

      {/* Transactions Table */}
      <div className="card-base overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-[#556b6d] dark:text-[#94b3b0]">Loading payment records…</div>
        ) : rows.length === 0 ? (
          <div className="p-12 text-center">
            <div className="w-12 h-12 rounded-2xl bg-brand-50 dark:bg-surface-raised flex items-center justify-center mx-auto mb-3">
              <CreditCard className="w-6 h-6 text-brand-700 dark:text-brand-300" />
            </div>
            <p className="text-sm font-semibold text-[#0e2a2d] dark:text-white">No payment transactions yet</p>
            <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1 max-w-md mx-auto">
              When enrollees pay for registration or renewal through voice, WhatsApp, the self-service portal, or a staff-generated link, every transaction and receipt appears here.
            </p>
          </div>
        ) : (
          <div className="table-responsive">
            <table className="w-full text-sm text-left">
              <thead className="border-b border-paper-200 dark:border-surface-border bg-paper-50 dark:bg-surface-raised/50 text-[11px] uppercase tracking-wider text-[#556b6d] dark:text-[#94b3b0]">
                <tr>
                  <th className="px-5 py-3.5 font-semibold">Reference / Receipt</th>
                  <th className="px-5 py-3.5 font-semibold">Enrollee</th>
                  <th className="px-5 py-3.5 font-semibold">Plan</th>
                  <th className="px-5 py-3.5 font-semibold text-right">Amount</th>
                  <th className="px-5 py-3.5 font-semibold">Status</th>
                  <th className="px-5 py-3.5 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200 dark:divide-surface-border">
                {rows.map((r) => (
                  <tr key={r.reference || r.contactId} className="hover:bg-paper-50 dark:hover:bg-surface-raised/40">
                    <td className="px-5 py-3.5">
                      <p className="font-mono text-xs font-semibold text-[#0e2a2d] dark:text-white">{r.reference || '—'}</p>
                      {r.receiptNumber && (
                        <p className="font-mono text-[11px] text-brand-700 dark:text-brand-300 mt-0.5">{r.receiptNumber}</p>
                      )}
                    </td>
                    <td className="px-5 py-3.5">
                      <p className="font-semibold text-[#0e2a2d] dark:text-white">{r.fullName}</p>
                      <p className="text-xs text-[#556b6d] dark:text-[#94b3b0]">
                        {r.phoneNumber}{r.lga ? ` · ${r.lga}` : ''}
                      </p>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-[#3e5759] dark:text-[#b9d3cf]">{r.planType}</td>
                    <td className="px-5 py-3.5 text-right font-semibold tabular-nums text-[#0e2a2d] dark:text-white">
                      ₦{r.amountNaira.toLocaleString()}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <span className={statusBadge(r.status)}>
                        {r.status === 'PAID' && <CheckCircle2 className="w-3 h-3 shrink-0" />}
                        {r.status === 'PENDING' && <Clock className="w-3 h-3 shrink-0" />}
                        {(r.status === 'FAILED' || r.status === 'ABANDONED') && <XCircle className="w-3 h-3 shrink-0" />}
                        <span>{r.status}</span>
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right whitespace-nowrap space-x-2">
                      {r.status !== 'PAID' && r.reference && (
                        <button
                          onClick={() => void handleVerify(r.reference)}
                          disabled={busyRef === r.reference}
                          className="px-2.5 py-1.5 rounded-lg border border-paper-300 dark:border-surface-border text-xs font-semibold text-[#0e2a2d] dark:text-[#dcebe8] hover:border-brand-400 disabled:opacity-50"
                        >
                          {busyRef === r.reference ? 'Checking…' : 'Verify'}
                        </button>
                      )}
                      {r.reference && (
                        <button
                          onClick={() => void handleOpenReceipt(r.reference)}
                          disabled={busyRef === r.reference}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-brand-50 dark:bg-surface-raised text-brand-800 dark:text-brand-200 text-xs font-semibold hover:bg-brand-100 dark:hover:bg-surface-border"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          Receipt
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Generate Payment Link Modal */}
      {showInitiate && (
        <div className="fixed inset-0 z-50 bg-[#082c2e]/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="card-base w-full max-w-md p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <p className="eyebrow">Digital Checkout</p>
                <h2 className="font-editorial text-2xl text-[#0e2a2d] dark:text-white mt-0.5">Generate Payment Link</h2>
              </div>
              <button onClick={() => setShowInitiate(false)} aria-label="Close modal" className="p-1.5 rounded-lg hover:bg-paper-200 dark:hover:bg-surface-raised">
                <X className="w-4 h-4" />
              </button>
            </div>

            {generatedLink ? (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-brand-50 dark:bg-surface-raised border border-brand-200 dark:border-surface-border space-y-2">
                  <p className="text-xs font-semibold text-brand-800 dark:text-brand-200">Secure payment link ready</p>
                  <p className="text-xs text-[#3e5759] dark:text-[#b9d3cf]">
                    Reference: <span className="font-mono font-semibold">{generatedLink.reference}</span> · ₦{generatedLink.amountNaira.toLocaleString()}
                  </p>
                  <p className="text-xs font-mono break-all text-[#0e2a2d] dark:text-white bg-white dark:bg-surface-card p-2.5 rounded-lg border border-paper-300 dark:border-surface-border">
                    {generatedLink.url}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(generatedLink.url);
                      setNotice('Payment link copied to clipboard.');
                    }}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
                  >
                    <Copy className="w-3.5 h-3.5" /> Copy Link
                  </button>
                  <a
                    href={generatedLink.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-paper-300 dark:border-surface-border text-xs font-semibold"
                  >
                    Open <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>
            ) : (
              <form onSubmit={handleInitiate} className="space-y-4">
                <div>
                  <label htmlFor="pay-contact" className="block text-xs font-semibold text-[#3e5759] dark:text-[#b9d3cf] mb-1">
                    Enrollee
                  </label>
                  <select
                    id="pay-contact"
                    required
                    value={contactId}
                    onChange={(e) => setContactId(e.target.value)}
                    className="select-base"
                  >
                    <option value="">Select enrollee…</option>
                    {contacts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.fullName} ({c.phoneNumber})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="pay-plan" className="block text-xs font-semibold text-[#3e5759] dark:text-[#b9d3cf] mb-1">
                    Scheme Plan
                  </label>
                  <select
                    id="pay-plan"
                    value={planType}
                    onChange={(e) => handlePlanChange(e.target.value)}
                    className="select-base"
                  >
                    <option value="Informal Sector (Individual)">Informal Sector — Individual (₦12,000/yr)</option>
                    <option value="Informal Sector (Family of 6)">Informal Sector — Family of 6 (₦50,000/yr)</option>
                    <option value="Scheme Renewal (Individual)">Scheme Renewal — Individual (₦12,000/yr)</option>
                    <option value="Scheme Renewal (Family)">Scheme Renewal — Family (₦50,000/yr)</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="pay-amount" className="block text-xs font-semibold text-[#3e5759] dark:text-[#b9d3cf] mb-1">
                    Amount (₦ NGN)
                  </label>
                  <input
                    id="pay-amount"
                    type="number"
                    min="0"
                    required
                    value={amountNaira}
                    onChange={(e) => setAmountNaira(e.target.value)}
                    className="input-base tabular-nums"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowInitiate(false)}
                    className="px-4 py-2 rounded-xl border border-paper-300 dark:border-surface-border text-xs font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={initiating}
                    className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    {initiating ? 'Generating…' : 'Generate Link'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Electronic Receipt Modal */}
      {receipt && (
        <div className="fixed inset-0 z-50 bg-[#082c2e]/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="card-base w-full max-w-md p-6 space-y-5">
            <div className="flex items-start justify-between border-b border-paper-200 dark:border-surface-border pb-4">
              <div>
                <p className="eyebrow">Official Electronic Receipt</p>
                <h2 className="font-editorial text-2xl text-[#0e2a2d] dark:text-white mt-0.5">PLASCHEMA</h2>
                <p className="text-xs text-[#556b6d] dark:text-[#94b3b0]">
                  Plateau State Contributory Healthcare Management Agency
                </p>
              </div>
              <button onClick={() => setReceipt(null)} aria-label="Close receipt" className="p-1.5 rounded-lg hover:bg-paper-200 dark:hover:bg-surface-raised">
                <X className="w-4 h-4" />
              </button>
            </div>

            <dl className="grid grid-cols-2 gap-y-3 text-xs">
              <dt className="text-[#556b6d] dark:text-[#94b3b0]">Receipt No.</dt>
              <dd className="font-mono font-semibold text-right">{receipt.receiptNumber}</dd>

              <dt className="text-[#556b6d] dark:text-[#94b3b0]">Payment Ref</dt>
              <dd className="font-mono text-right">{receipt.reference}</dd>

              <dt className="text-[#556b6d] dark:text-[#94b3b0]">Enrollee</dt>
              <dd className="font-semibold text-right">{receipt.enrolleeName}</dd>

              <dt className="text-[#556b6d] dark:text-[#94b3b0]">Phone</dt>
              <dd className="text-right">{receipt.phoneNumber}</dd>

              <dt className="text-[#556b6d] dark:text-[#94b3b0]">Plan</dt>
              <dd className="text-right">{receipt.planType}</dd>

              <dt className="text-[#556b6d] dark:text-[#94b3b0]">Status</dt>
              <dd className="text-right">
                <span className={statusBadge(receipt.status)}>{receipt.status}</span>
              </dd>

              {receipt.enrolleeId && (
                <>
                  <dt className="text-[#556b6d] dark:text-[#94b3b0]">Enrollee ID</dt>
                  <dd className="font-mono font-semibold text-right">{receipt.enrolleeId}</dd>
                </>
              )}

              <dt className="text-[#556b6d] dark:text-[#94b3b0] pt-2 border-t border-paper-200 dark:border-surface-border font-semibold">Amount</dt>
              <dd className="pt-2 border-t border-paper-200 dark:border-surface-border text-right font-editorial text-xl tabular-nums text-brand-700 dark:text-brand-300">
                ₦{receipt.amountNaira.toLocaleString()}
              </dd>
            </dl>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
              >
                <Printer className="w-3.5 h-3.5" /> Print / Save PDF
              </button>
              <button
                onClick={() => setReceipt(null)}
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
