"use client";
import React, { useEffect, useState } from 'react';
import { api, API_URL } from '@/lib/api';
import {
  Users,
  MessageSquareText,
  PhoneCall,
  BookOpen,
  Clock,
  CheckCircle2,
  Bot,
  ArrowRight,
  RefreshCw,
  Phone,
  ArrowUpRight,
  AlertTriangle,
  Headphones,
  Flag,
} from 'lucide-react';
import Link from 'next/link';
import { HELPLINE_NAME } from '@/lib/brand';

interface Stats {
  contacts: number | null;
  calls: number | null;
  docs: number | null;
  conversations: number | null;
  bookings: number | null;
  openTickets: number | null;
}

interface Activity {
  id: string;
  type: 'call' | 'message' | 'contact' | 'booking';
  title: string;
  subtitle: string;
  time: string;
  status?: string;
}

interface CaseSummary {
  byStage?: Record<string, number>;
  openByCategory?: Record<string, number>;
  overdue?: number;
  referralsAwaitingResponse?: number;
}

const ACTIVITY_HREF: Record<Activity['type'], string> = {
  call: '/telephony',
  message: '/conversations',
  contact: '/crm',
  booking: '/scheduling',
};

function greetingForHour(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

export default function DashboardPage() {
  const [stats, setStats] = useState<Stats>({
    contacts: null,
    calls: null,
    docs: null,
    conversations: null,
    bookings: null,
    openTickets: null,
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [callsUnavailable, setCallsUnavailable] = useState(false);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [caseSummary, setCaseSummary] = useState<CaseSummary | null>(null);
  const [openCases, setOpenCases] = useState<any[]>([]);
  const [callbacksDue, setCallbacksDue] = useState<number | null>(null);
  const [callbacksOverdue, setCallbacksOverdue] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [orgName, setOrgName] = useState('');
  const [firstName, setFirstName] = useState('');
  const [timeRange, setTimeRange] = useState<'7d' | '30d' | '90d'>('7d');
  const [dashboardData, setDashboardData] = useState<any>(null);

  const fetchAll = async (attempt = 0) => {
    const token = localStorage.getItem('ace_token');
    if (!token) {
      setLoading(false);
      return;
    }
    setLoading(true);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45_000);
    let dashboardStatus: number | 'unreachable' | null = null;

    const safeFetch = (url: string, opts: RequestInit = {}) =>
      fetch(url, { ...opts, signal: controller.signal })
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null);
    const dashboardFetch = (url: string, opts: RequestInit = {}) =>
      fetch(url, { ...opts, signal: controller.signal })
        .then(r => {
          dashboardStatus = r.status;
          return r.ok ? r.json() : null;
        })
        .catch(() => {
          dashboardStatus = 'unreachable';
          return null;
        });

    try {
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };

      const [docsRes, callsRes, orgRes, dashboardRes, caseSummaryRes, casesListRes, callbacksRes] =
        await Promise.allSettled([
          api.knowledge.getDocuments().catch(() => null),
          api.telephony.getCallLogs().catch(() => null),
          safeFetch(`${API_URL}/api/organizations/me`, { headers }),
          dashboardFetch(`${API_URL}/api/analytics/dashboard?period=${timeRange}`, { headers }),
          api.cases.summary().catch(() => null),
          api.cases.list({}).catch(() => null),
          safeFetch(`${API_URL}/api/callbacks`, { headers }),
        ]);

      clearTimeout(timeout);

      const toArray = (val: any) => {
        if (!val) return [];
        if (Array.isArray(val)) return val;
        if (Array.isArray(val.documents)) return val.documents;
        if (Array.isArray(val.calls)) return val.calls;
        if (Array.isArray(val.cases)) return val.cases;
        if (Array.isArray(val.callbacks)) return val.callbacks;
        if (Array.isArray(val.data)) return val.data;
        return [];
      };

      const docs = docsRes.status === 'fulfilled' ? toArray(docsRes.value) : [];
      const calls = callsRes.status === 'fulfilled' ? toArray(callsRes.value) : [];
      const dashboard = dashboardRes.status === 'fulfilled' ? (dashboardRes.value || null) : null;

      if (dashboard) setDashboardData(dashboard);

      const m = dashboard?.metrics ?? {};

      if (!dashboard) {
        if (dashboardStatus === 401) {
          setLoadError('Your session has expired. Sign in again to see the current figures.');
        } else if (dashboardStatus === 'unreachable' && attempt === 0) {
          setLoadError('The server is starting up. Trying again…');
          setTimeout(() => void fetchAll(1), 3_000);
          return;
        } else {
          setLoadError(
            dashboardStatus === 'unreachable'
              ? 'The server did not answer, so none of the numbers below are current.'
              : `The dashboard figures could not be loaded (error ${dashboardStatus}), so none of the numbers below are current.`
          );
        }
      } else {
        setLoadError(null);
      }
      setUnavailable(Array.isArray(dashboard?.unavailable) ? dashboard.unavailable : []);

      const count = (v: unknown): number | null => (typeof v === 'number' ? v : null);

      setStats({
        contacts: count(m.totalContacts),
        calls: count(m.totalCalls),
        docs: docsRes.status === 'fulfilled' && docsRes.value !== null ? docs.length : null,
        conversations: count(m.totalConversations),
        bookings: count(m.totalBookings),
        openTickets: count(m.openTickets),
      });

      if (caseSummaryRes.status === 'fulfilled' && caseSummaryRes.value) {
        setCaseSummary(caseSummaryRes.value);
      }

      if (casesListRes.status === 'fulfilled' && casesListRes.value) {
        const list = toArray(casesListRes.value).filter(
          (c: any) => c.caseStage !== 'RESOLVED' && c.caseStage !== 'CLOSED'
        );
        list.sort((a: any, b: any) => {
          const da = a.dueAt ? new Date(a.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
          const db = b.dueAt ? new Date(b.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
          return da - db;
        });
        setOpenCases(list.slice(0, 5));
      }

      if (callbacksRes.status === 'fulfilled' && callbacksRes.value !== null) {
        const cbs = toArray(callbacksRes.value);
        const active = cbs.filter((cb: any) =>
          ['PENDING', 'SCHEDULED', 'IN_PROGRESS', 'ATTEMPTED'].includes(String(cb.status || '').toUpperCase())
        );
        const now = Date.now();
        const overdueCount = active.filter(
          (cb: any) => cb.scheduledFor && new Date(cb.scheduledFor).getTime() < now
        ).length;
        setCallbacksDue(active.length);
        setCallbacksOverdue(overdueCount);
      } else {
        setCallbacksDue(null);
        setCallbacksOverdue(0);
      }

      if (orgRes.status === 'fulfilled' && orgRes.value?.name) {
        setOrgName(orgRes.value.name);
      }

      try {
        const u = JSON.parse(localStorage.getItem('ace_user') || 'null');
        if (u?.fullName) {
          const parts = String(u.fullName).trim().split(/\s+/);
          const honorifics = new Set(['dr', 'dr.', 'mr', 'mr.', 'mrs', 'mrs.', 'ms', 'ms.', 'prof', 'prof.', 'engr', 'engr.', 'alhaji', 'mallam']);
          const display = parts.length > 1 && honorifics.has(parts[0].toLowerCase()) ? parts[1] : parts[0];
          setFirstName(display);
        }
      } catch {
        /* ignore malformed session */
      }

      const recentActivities: Activity[] = [];
      calls.slice(0, 5).forEach((c: any) => {
        recentActivities.push({
          id: c.id,
          type: 'call',
          title: `Voice call ${c.status === 'COMPLETED' ? 'completed' : 'ended'}`,
          subtitle: `From ${c.fromNumber || 'a withheld number'} · ${Math.round((c.durationSeconds || 0) / 60)}m ${(c.durationSeconds || 0) % 60}s`,
          time: c.startedAt
            ? new Date(c.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : 'Recently',
          status: c.status,
        });
      });
      setCallsUnavailable(callsRes.status !== 'fulfilled' || callsRes.value === null);
      setActivities(recentActivities);
    } catch (err: any) {
      console.error('Failed to load dashboard stats', err);
      setLoadError(err?.message || 'The dashboard could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeRange]);

  const [agentDrift, setAgentDrift] = useState<string[]>([]);
  const [callHealth, setCallHealth] = useState<any>(null);
  useEffect(() => {
    let role: string | undefined;
    try {
      role = JSON.parse(localStorage.getItem('ace_user') || '{}').role;
    } catch {
      /* ignore */
    }
    if (role !== 'OWNER' && role !== 'ADMIN') return;
    let cancelled = false;
    void Promise.allSettled([
      api.agentProvisioning.getStatus(),
      api.agentProvisioning.getCallHealth(),
    ]).then(([statusRes, healthRes]) => {
      if (cancelled) return;
      if (statusRes.status === 'fulfilled' && statusRes.value?.configured) {
        setAgentDrift(Array.isArray(statusRes.value.drift) ? statusRes.value.drift : []);
      }
      if (healthRes.status === 'fulfilled') setCallHealth(healthRes.value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const today = new Date().toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  const num = (v: number | null) => (v === null ? '—' : v.toLocaleString());

  type WeeklyDataPoint = { day: string; whatsapp: number; voice: number; web: number };
  const raw = dashboardData?.weeklyData;
  const trendUnavailable = !!raw && raw.conversations === null && raw.calls === null;
  const weeklyData: WeeklyDataPoint[] = (() => {
    if (!raw?.labels || !Array.isArray(raw.labels) || trendUnavailable) return [];
    return (raw.labels as string[]).map((label: string, i: number) => ({
      day: label,
      whatsapp: (raw.whatsapp as number[] | null)?.[i] ?? 0,
      voice: (raw.calls as number[] | null)?.[i] ?? 0,
      web: (raw.webchat as number[] | null)?.[i] ?? 0,
    }));
  })();

  const maxVal = weeklyData.length
    ? Math.max(...weeklyData.map((d) => Math.max(d.whatsapp, d.voice, d.web, 1)))
    : 1;
  const hasChartActivity = weeklyData.some((d) => d.whatsapp > 0 || d.voice > 0 || d.web > 0);

  const channelTotals = weeklyData.reduce(
    (acc, d) => ({
      voice: acc.voice + d.voice,
      whatsapp: acc.whatsapp + d.whatsapp,
      web: acc.web + d.web,
    }),
    { voice: 0, whatsapp: 0, web: 0 }
  );
  const channelSum = channelTotals.voice + channelTotals.whatsapp + channelTotals.web;
  const pct = (part: number) => (channelSum > 0 ? Math.round((part / channelSum) * 100) : 0);
  const voicePct = pct(channelTotals.voice);
  const waPct = pct(channelTotals.whatsapp);
  const webPct = channelSum > 0 ? Math.max(0, 100 - voicePct - waPct) : 0;

  const aiResolutionRate: number | null = dashboardData?.aiMetrics?.resolutionRate ?? null;
  const aiReplyRate: number | null = dashboardData?.aiMetrics?.aiReplyRate ?? null;
  const handoverRate: number | null = dashboardData?.aiMetrics?.handoverRate ?? null;

  const stageCounts = caseSummary?.byStage ?? {};
  const newCount = (stageCounts.RECEIVED ?? 0) + (stageCounts.REOPENED ?? 0);
  const assignedCount =
    (stageCounts.CLASSIFIED ?? 0) +
    (stageCounts.ASSIGNED ?? 0) +
    (stageCounts.UNDER_REVIEW ?? 0) +
    (stageCounts.ACTION_IN_PROGRESS ?? 0);
  const referredCount = caseSummary?.referralsAwaitingResponse ?? 0;
  const stageBarTotal = Math.max(newCount + assignedCount + referredCount, 1);

  if (loading) {
    return (
      <div className="space-y-6 max-w-7xl mx-auto pb-12 animate-pulse">
        <div className="h-16 rounded-2xl bg-paper-200 dark:bg-surface-raised w-2/3" />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 h-72 rounded-[24px] bg-paper-200 dark:bg-surface-raised" />
          <div className="space-y-5">
            <div className="h-32 rounded-[20px] bg-paper-200 dark:bg-surface-raised" />
            <div className="h-32 rounded-[20px] bg-paper-200 dark:bg-surface-raised" />
          </div>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-28 rounded-[20px] bg-paper-200 dark:bg-surface-raised" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* Live Operational Health Alerts */}
      {callHealth?.alert && (
        <Link
          href="/settings"
          role="alert"
          className="flex items-start gap-3 p-4 rounded-2xl border border-red-300 dark:border-red-500/40 bg-red-50 dark:bg-red-500/10 hover:bg-red-100 dark:hover:bg-red-500/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
        >
          <AlertTriangle className="w-5 h-5 shrink-0 text-red-700 dark:text-red-400 mt-0.5" />
          <div className="min-w-0">
            <p className="text-sm font-bold text-red-900 dark:text-red-200">Calls are being dropped</p>
            <p className="text-xs text-red-800 dark:text-red-300/90 mt-0.5">
              {callHealth.abnormal} of {callHealth.total} phone calls in the last {callHealth.windowHours} hours ended abnormally. Open Settings → Hosted Agent for details.
            </p>
          </div>
        </Link>
      )}
      {callHealth?.recognition?.alert && (
        <Link
          href="/settings"
          role="alert"
          className="flex items-start gap-3 p-4 rounded-2xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 hover:bg-amber-100 dark:hover:bg-amber-500/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
        >
          <AlertTriangle className="w-5 h-5 shrink-0 text-amber-700 dark:text-amber-400 mt-0.5" />
          <div className="min-w-0">
            <p className="text-sm font-bold text-amber-900 dark:text-amber-200">Returning callers are not being recognised</p>
            <p className="text-xs text-amber-800 dark:text-amber-300/90 mt-0.5">
              {callHealth.recognition.missed} of {callHealth.recognition.inboundCalls} calls in the last {callHealth.windowHours} hours reached the agent without caller lookup.
            </p>
          </div>
        </Link>
      )}
      {agentDrift.length > 0 && (
        <Link
          href="/settings"
          className="flex items-start gap-3 p-4 rounded-2xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 hover:bg-amber-100 dark:hover:bg-amber-500/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
        >
          <AlertTriangle className="w-5 h-5 shrink-0 text-amber-700 dark:text-amber-400 mt-0.5" />
          <div className="min-w-0">
            <p className="text-sm font-bold text-amber-900 dark:text-amber-200">The live phone agent differs from this platform</p>
            <p className="text-xs text-amber-800 dark:text-amber-300/90 mt-0.5">
              {agentDrift.length} setting{agentDrift.length === 1 ? '' : 's'} on the agent callers reach {agentDrift.length === 1 ? 'does' : 'do'} not match. Open Settings to sync.
            </p>
          </div>
        </Link>
      )}
      {(loadError || unavailable.length > 0) && (
        <div className="flex items-start gap-3 p-4 rounded-2xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10">
          <AlertTriangle className="w-5 h-5 shrink-0 text-amber-700 dark:text-amber-400 mt-0.5" />
          <div className="min-w-0">
            <p className="text-sm font-bold text-amber-900 dark:text-amber-200">
              {loadError ? 'Dashboard figures unavailable' : 'Some figures could not be read'}
            </p>
            <p className="text-xs text-amber-800 dark:text-amber-300/90 mt-0.5">
              {loadError ?? `Shown as "—": ${unavailable.join(', ')}. Everything else on this page is current.`}
            </p>
            <button
              onClick={() => void fetchAll()}
              className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border border-amber-400 dark:border-amber-500/50 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-500/15"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Try again
            </button>
          </div>
        </div>
      )}

      {/* Editorial Greeting Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">{today}</p>
          <h1 className="font-editorial text-[34px] leading-tight text-[#0e2a2d] dark:text-white mt-1">
            {firstName ? `${greetingForHour()}, ${firstName}` : greetingForHour()}
          </h1>
          <p className="text-sm text-[#3e5759] dark:text-[#94b3b0] mt-1">
            {orgName ? `${orgName} — ` : ''}Here is how {HELPLINE_NAME} is serving enrollees.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex p-1 rounded-xl bg-paper-200 dark:bg-surface-raised">
            {(['7d', '30d', '90d'] as const).map((p) => (
              <button
                key={p}
                onClick={() => setTimeRange(p)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all ${
                  timeRange === p
                    ? 'bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-white shadow-sm'
                    : 'text-[#556b6d] dark:text-[#94b3b0] hover:text-[#0e2a2d] dark:hover:text-white'
                }`}
              >
                {p === '7d' ? '7 days' : p === '30d' ? '30 days' : '90 days'}
              </button>
            ))}
          </div>

          <button
            onClick={() => void fetchAll()}
            className="p-2.5 rounded-xl bg-white dark:bg-surface-card border border-paper-300 dark:border-surface-border text-[#3e5759] dark:text-[#b9d3cf] hover:border-brand-300 dark:hover:border-brand-600 transition-colors"
            title="Refresh figures"
            aria-label="Refresh figures"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <Link
            href="/agent-console"
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white font-semibold text-xs transition-colors shadow-sm"
          >
            <Headphones className="w-4 h-4" />
            Open Officer Desk
          </Link>
        </div>
      </div>

      {/* Hero Bento Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Deep Teal Hero Card */}
        <div
          className="lg:col-span-2 rounded-[24px] bg-brand-800 text-white p-7 relative overflow-hidden"
          style={{
            backgroundImage:
              'radial-gradient(circle at 95% 110%, rgba(238,116,87,0.22), transparent 42%), radial-gradient(circle at 80% -20%, rgba(255,255,255,0.08), transparent 40%)',
          }}
        >
          <div className="relative z-10 flex flex-col md:flex-row gap-8">
            <div className="flex-1 min-w-0">
              <p className="text-[11px] uppercase tracking-[0.16em] font-semibold text-[#b5dfd8]">
                Enrollee threads ({timeRange === '7d' ? 'last 7 days' : timeRange === '30d' ? 'last 30 days' : 'last 90 days'})
              </p>
              <div className="flex items-end gap-3 mt-2">
                <span className="font-editorial text-[56px] leading-none tabular-nums">
                  {num(stats.conversations)}
                </span>
                <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-white/15 text-[#e4f5f2] mb-1.5">
                  {num(stats.calls)} voice calls
                </span>
              </div>

              <div className="grid grid-cols-3 gap-4 mt-6">
                <div>
                  <p className="text-[12px] text-[#b5dfd8]">AI reply share</p>
                  <p className="text-2xl font-semibold tabular-nums mt-0.5">
                    {aiReplyRate === null ? '—' : `${aiReplyRate}%`}
                  </p>
                </div>
                <div>
                  <p className="text-[12px] text-[#b5dfd8]">Case resolution</p>
                  <p className="text-2xl font-semibold tabular-nums mt-0.5">
                    {aiResolutionRate === null ? '—' : `${aiResolutionRate}%`}
                  </p>
                </div>
                <div>
                  <p className="text-[12px] text-[#b5dfd8]">Officer handover</p>
                  <p className="text-2xl font-semibold tabular-nums mt-0.5">
                    {handoverRate === null ? '—' : `${handoverRate}%`}
                  </p>
                </div>
              </div>

              {/* Daily Channel Activity Bars */}
              <div className="mt-6 pt-4 border-t border-white/10">
                {!hasChartActivity ? (
                  <p className="text-xs text-[#b5dfd8] py-4">
                    {trendUnavailable || loadError
                      ? 'Daily activity could not be loaded — figures are unknown, not zero.'
                      : 'No conversations recorded in this period yet. Activity appears as enrollees call or message.'}
                  </p>
                ) : (
                  <div className="h-24 flex items-end justify-between gap-2">
                    {weeklyData.map((d, idx) => (
                      <div key={idx} className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end">
                        <div className="w-full flex items-end justify-center gap-1 h-full">
                          <div
                            className="w-2 rounded-t-sm bg-[#7fd6cb]"
                            style={{ height: `${Math.max((d.voice / maxVal) * 100, d.voice > 0 ? 10 : 0)}%` }}
                            title={`Voice: ${d.voice}`}
                          />
                          <div
                            className="w-2 rounded-t-sm bg-[#f39a84]"
                            style={{ height: `${Math.max((d.whatsapp / maxVal) * 100, d.whatsapp > 0 ? 10 : 0)}%` }}
                            title={`WhatsApp: ${d.whatsapp}`}
                          />
                        </div>
                        <span className="text-[10.5px] text-[#b5dfd8]">{d.day}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Channel Mix Ring */}
            <div className="md:w-[170px] flex flex-col items-center justify-center shrink-0">
              <svg width="136" height="136" viewBox="0 0 42 42" aria-label="Channel mix">
                <circle cx="21" cy="21" r="15.9" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="5" />
                {channelSum > 0 && (
                  <>
                    <circle
                      cx="21"
                      cy="21"
                      r="15.9"
                      fill="none"
                      stroke="#7fd6cb"
                      strokeWidth="5"
                      strokeDasharray={`${voicePct} ${100 - voicePct}`}
                      strokeDashoffset="25"
                    />
                    <circle
                      cx="21"
                      cy="21"
                      r="15.9"
                      fill="none"
                      stroke="#f39a84"
                      strokeWidth="5"
                      strokeDasharray={`${waPct} ${100 - waPct}`}
                      strokeDashoffset={25 - voicePct}
                    />
                    <circle
                      cx="21"
                      cy="21"
                      r="15.9"
                      fill="none"
                      stroke="#f2c46d"
                      strokeWidth="5"
                      strokeDasharray={`${webPct} ${100 - webPct}`}
                      strokeDashoffset={25 - voicePct - waPct}
                    />
                  </>
                )}
                <text x="21" y="20" textAnchor="middle" fill="#ffffff" fontSize="6" fontWeight="700">
                  {channelSum > 0 ? channelSum.toLocaleString() : '—'}
                </text>
                <text x="21" y="26" textAnchor="middle" fill="#b5dfd8" fontSize="3.2">
                  total
                </text>
              </svg>
              <div className="space-y-1.5 text-xs mt-3 w-full">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#7fd6cb]" />
                  <span>Voice</span>
                  <span className="ml-auto tabular-nums font-semibold">{channelSum > 0 ? `${voicePct}%` : '—'}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#f39a84]" />
                  <span>WhatsApp</span>
                  <span className="ml-auto tabular-nums font-semibold">{channelSum > 0 ? `${waPct}%` : '—'}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#f2c46d]" />
                  <span>Web chat</span>
                  <span className="ml-auto tabular-nums font-semibold">{channelSum > 0 ? `${webPct}%` : '—'}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Side Action Cards: Open Complaints + Callbacks */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-5">
          <Link
            href="/cases"
            className="card-base p-5 hover:border-brand-300 dark:hover:border-brand-600 group flex flex-col justify-between"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="eyebrow">Open complaints</span>
              {caseSummary?.overdue ? (
                <span className="badge-coral">{caseSummary.overdue} overdue</span>
              ) : (
                <span className="badge-teal">On track</span>
              )}
            </div>
            <div className="flex items-end gap-2 mt-3">
              <span className="font-editorial text-[40px] leading-none tabular-nums text-[#0e2a2d] dark:text-white">
                {num(stats.openTickets)}
              </span>
              <span className="text-sm text-[#556b6d] dark:text-[#94b3b0] mb-1">cases</span>
            </div>
            <div className="mt-4">
              <div className="flex h-2 rounded-full overflow-hidden bg-paper-200 dark:bg-surface-raised">
                <div style={{ width: `${(newCount / stageBarTotal) * 100}%` }} className="bg-coral-500" />
                <div style={{ width: `${(assignedCount / stageBarTotal) * 100}%` }} className="bg-amber-500" />
                <div style={{ width: `${(referredCount / stageBarTotal) * 100}%` }} className="bg-brand-500" />
              </div>
              <div className="flex justify-between text-[11.5px] text-[#556b6d] dark:text-[#94b3b0] mt-2">
                <span>{newCount} new</span>
                <span>{assignedCount} in progress</span>
                <span>{referredCount} referred</span>
              </div>
            </div>
          </Link>

          <Link
            href="/callbacks"
            className="card-base p-5 hover:border-brand-300 dark:hover:border-brand-600 group flex flex-col justify-between"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="eyebrow">Callbacks queued</span>
              {callbacksOverdue > 0 ? (
                <span className="badge-coral">{callbacksOverdue} overdue</span>
              ) : (
                <span className="badge-gray">Desk queue</span>
              )}
            </div>
            <div className="flex items-end gap-2 mt-3">
              <span className="font-editorial text-[40px] leading-none tabular-nums text-[#0e2a2d] dark:text-white">
                {num(callbacksDue)}
              </span>
              <span className="text-sm text-[#556b6d] dark:text-[#94b3b0] mb-1">awaiting call</span>
            </div>
            <div className="flex items-center justify-between text-xs font-semibold text-brand-700 dark:text-brand-300 mt-4">
              <span>Open callback queue</span>
              <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
            </div>
          </Link>
        </div>
      </div>

      {/* Four Secondary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          title="Total Enrollees"
          href="/crm"
          value={num(stats.contacts)}
          subtitle="Enrollees who have contacted the agency"
          icon={<Users className="w-4 h-4 text-brand-700 dark:text-brand-300" />}
        />
        <KpiCard
          title="Voice Calls"
          href="/telephony"
          value={num(stats.calls)}
          subtitle="Handled on the helpline"
          icon={<PhoneCall className="w-4 h-4 text-brand-700 dark:text-brand-300" />}
        />
        <KpiCard
          title="Conversations"
          href="/conversations"
          value={num(stats.conversations)}
          subtitle="Voice & WhatsApp threads"
          icon={<MessageSquareText className="w-4 h-4 text-coral-700 dark:text-coral-400" />}
        />
        <KpiCard
          title="Knowledge Articles"
          href="/knowledge"
          value={num(stats.docs)}
          subtitle="Approved sources the assistant answers from"
          icon={<BookOpen className="w-4 h-4 text-brand-700 dark:text-brand-300" />}
        />
      </div>

      {/* Bottom Operational Row: Recent Activity + Urgent Complaints */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        {/* Recent Helpline Activity */}
        <div className="lg:col-span-2 card-base p-6 flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <p className="eyebrow">Recent activity</p>
              <h2 className="font-editorial text-xl text-[#0e2a2d] dark:text-white mt-0.5">
                Latest calls
              </h2>
            </div>
            <Link
              href="/conversations"
              className="text-xs font-semibold text-brand-700 dark:text-brand-300 hover:underline inline-flex items-center gap-1"
            >
              All threads <ArrowRight className="w-3 h-3" />
            </Link>
          </div>

          <div className="divide-y divide-paper-200 dark:divide-surface-border flex-1">
            {callsUnavailable ? (
              <div className="py-8 text-center">
                <AlertTriangle className="w-6 h-6 mx-auto text-amber-600 dark:text-amber-400" />
                <p className="text-sm font-semibold text-[#0e2a2d] dark:text-white mt-2">
                  Recent activity unavailable
                </p>
                <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">
                  The call history could not be loaded. This is not a quiet day — it is unknown.
                </p>
                <button
                  onClick={() => void fetchAll()}
                  className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-paper-300 dark:border-surface-border text-[#0e2a2d] dark:text-white"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Try again
                </button>
              </div>
            ) : activities.length === 0 ? (
              <div className="py-4 space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-brand-50 dark:bg-surface-raised flex items-center justify-center shrink-0">
                    <Bot className="w-5 h-5 text-brand-700 dark:text-brand-300" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-[#0e2a2d] dark:text-white">No calls recorded yet</p>
                    <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-0.5">
                      Complete the setup steps below to start answering enrollees.
                    </p>
                  </div>
                </div>
                <ul className="space-y-2">
                  {[
                    { done: (stats.conversations ?? 0) > 0, label: 'Connect WhatsApp line', href: '/settings' },
                    { done: (stats.calls ?? 0) > 0, label: 'Connect telephone line', href: '/telephony' },
                    { done: (stats.docs ?? 0) > 0, label: 'Publish PLASCHEMA knowledge base', href: '/knowledge' },
                    { done: (stats.contacts ?? 0) > 0, label: 'Add or import enrollees', href: '/crm' },
                  ].map((step) => (
                    <li key={step.label}>
                      <Link
                        href={step.href}
                        className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border text-xs transition-colors ${
                          step.done
                            ? 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/60 dark:bg-emerald-500/10 text-[#556b6d] dark:text-[#94b3b0] line-through'
                            : 'border-paper-300 dark:border-surface-border hover:border-brand-300 dark:hover:border-brand-600 text-[#0e2a2d] dark:text-white font-medium'
                        }`}
                      >
                        <span
                          className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
                            step.done
                              ? 'bg-emerald-600 text-white'
                              : 'border border-paper-300 dark:border-surface-border'
                          }`}
                        >
                          {step.done ? '✓' : ''}
                        </span>
                        <span className="flex-1">{step.label}</span>
                        {!step.done && <ArrowUpRight className="w-3.5 h-3.5 text-[#556b6d] dark:text-[#94b3b0]" />}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              activities.map((a) => (
                <Link
                  key={a.id}
                  href={ACTIVITY_HREF[a.type]}
                  className="py-3 flex items-center gap-3 hover:bg-paper-50 dark:hover:bg-surface-raised/60 rounded-xl px-2 -mx-2 transition-colors"
                >
                  <div className="w-9 h-9 rounded-xl bg-brand-50 dark:bg-surface-raised text-brand-700 dark:text-brand-300 flex items-center justify-center shrink-0">
                    {a.type === 'call' ? <Phone className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-semibold text-[#0e2a2d] dark:text-white truncate">{a.title}</p>
                    <p className="text-[11.5px] text-[#556b6d] dark:text-[#94b3b0] truncate">{a.subtitle}</p>
                  </div>
                  <span className="text-xs text-[#556b6d] dark:text-[#94b3b0] tabular-nums shrink-0">{a.time}</span>
                </Link>
              ))
            )}
          </div>
        </div>

        {/* Open Complaints & Cases Table */}
        <div className="lg:col-span-3 card-base p-6 flex flex-col">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <p className="eyebrow">Needs attention</p>
              <h2 className="font-editorial text-xl text-[#0e2a2d] dark:text-white mt-0.5">
                Open complaints &amp; cases
              </h2>
            </div>
            <Link
              href="/cases"
              className="px-3.5 py-2 rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised text-xs font-semibold text-[#0e2a2d] dark:text-white hover:border-brand-300 dark:hover:border-brand-600 transition-colors inline-flex items-center gap-1.5"
            >
              Open board <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {openCases.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10">
              <div className="w-11 h-11 rounded-2xl bg-brand-50 dark:bg-surface-raised flex items-center justify-center mb-3">
                <Flag className="w-5 h-5 text-brand-700 dark:text-brand-300" />
              </div>
              <p className="text-sm font-semibold text-[#0e2a2d] dark:text-white">No open complaints</p>
              <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1 max-w-xs">
                Complaints and facility reports logged by enrollees through voice or WhatsApp appear here with their deadline.
              </p>
            </div>
          ) : (
            <div className="table-responsive">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wider text-[#556b6d] dark:text-[#94b3b0]">
                    <th className="py-2 font-semibold">Ref</th>
                    <th className="py-2 font-semibold">Complaint</th>
                    <th className="py-2 font-semibold hidden sm:table-cell">LGA</th>
                    <th className="py-2 font-semibold text-right">Stage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-paper-200 dark:divide-surface-border">
                  {openCases.map((c) => {
                    const isOverdue = c.dueAt && new Date(c.dueAt).getTime() < Date.now();
                    return (
                      <tr key={c.id} className="hover:bg-paper-50 dark:hover:bg-surface-raised/50">
                        <td className="py-3 pr-3 font-mono text-xs text-[#3e5759] dark:text-[#94b3b0] whitespace-nowrap">
                          {c.referenceCode || c.id.slice(0, 8)}
                        </td>
                        <td className="py-3 pr-3">
                          <Link
                            href="/cases"
                            className="font-medium text-[#0e2a2d] dark:text-white hover:text-brand-700 dark:hover:text-brand-300 line-clamp-1"
                          >
                            {c.subject || c.summary || 'Enrollee complaint'}
                          </Link>
                        </td>
                        <td className="py-3 pr-3 text-[#556b6d] dark:text-[#94b3b0] hidden sm:table-cell whitespace-nowrap">
                          {c.lga || '—'}
                        </td>
                        <td className="py-3 text-right whitespace-nowrap">
                          <span className={isOverdue ? 'badge-coral' : 'badge-teal'}>
                            {isOverdue
                              ? 'Overdue'
                              : String(c.caseStage || 'OPEN').toLowerCase().replace(/_/g, ' ')}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="mt-4 pt-3 border-t border-paper-200 dark:border-surface-border flex items-center justify-between text-xs text-[#556b6d] dark:text-[#94b3b0]">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              {dashboardData ? 'Connected to live helpline analytics' : 'Analytics connection unavailable'}
            </span>
            <Link href="/analytics" className="font-semibold text-brand-700 dark:text-brand-300 hover:underline">
              View full insights →
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

function KpiCard({
  title,
  value,
  subtitle,
  icon,
  href,
}: {
  title: string;
  value: string;
  subtitle: string;
  icon: React.ReactNode;
  href: string;
}) {
  return (
    <Link
      href={href}
      className="card-base p-5 hover:border-brand-300 dark:hover:border-brand-600 group flex flex-col justify-between"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="eyebrow">{title}</span>
        <div className="w-8 h-8 rounded-xl bg-brand-50 dark:bg-surface-raised flex items-center justify-center shrink-0">
          {icon}
        </div>
      </div>
      <div className="mt-3">
        <p className="font-editorial text-3xl leading-none tabular-nums text-[#0e2a2d] dark:text-white">
          {value}
        </p>
        <p className="text-[11.5px] text-[#556b6d] dark:text-[#94b3b0] mt-2 line-clamp-1">
          {subtitle}
        </p>
      </div>
    </Link>
  );
}
