"use client";

import React, { useEffect, useMemo, useState } from 'react';
import { API_URL, apiFetch } from '@/lib/api';
import { useToast } from '@/components/ui/Toast';
import {
  Send,
  Smartphone,
  MessageSquare,
  Mail,
  AlertTriangle,
  CheckCircle2,
  Eye,
  RefreshCw,
} from 'lucide-react';

interface MessagingStatus {
  configured: boolean;
  baseUrl: string;
  defaultSenderId: string;
  defaultChannel: string;
  whatsappDeviceConfigured: boolean;
  balance?: number;
  currency?: string;
  approvedSenderIds: Array<{ senderId: string; status: string; company?: string }>;
  senderIdApproved: boolean;
  emailConfigured: boolean;
  emailProvider: string | null;
  emailProblem: string | null;
  error?: string;
}

const PLATEAU_LGAS = [
  '',
  'Barkin Ladi',
  'Bassa',
  'Bokkos',
  'Jos East',
  'Jos North',
  'Jos South',
  'Kanam',
  'Kanke',
  'Langtang North',
  'Langtang South',
  'Mangu',
  'Mikang',
  'Pankshin',
  "Qua'an Pan",
  'Riyom',
  'Shendam',
  'Wase',
];

const GSM7_RE =
  /^[\n\r\x20-\x7E£¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà€^{}\\[~\]|]*$/;

function inspectSmsClient(raw: string, preserveUnicode: boolean) {
  let text = raw.replace(/\r\n/g, '\n');
  const warnings: string[] = [];
  if (!preserveUnicode) {
    if (/₦/.test(text)) {
      warnings.push('₦ -> NGN');
      text = text.replace(/₦\s*/g, 'NGN ');
    }
    if (/[—–]/.test(text)) {
      warnings.push('—/– -> -');
      text = text.replace(/[—–]/g, '-');
    }
    if (/[•·]/.test(text)) {
      warnings.push('•/· -> -');
      text = text.replace(/[•·]/g, '-');
    }
    if (/[‘’“”]/.test(text)) {
      warnings.push('smart quotes -> ASCII');
      text = text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
    }
    if (/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u.test(text)) {
      warnings.push('emojis stripped for plain SMS');
      text = text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '');
    }
  }
  const encoding = GSM7_RE.test(text) ? 'plain' : 'unicode';
  const single = encoding === 'plain' ? 160 : 70;
  const multi = encoding === 'plain' ? 153 : 67;
  const segments = text.length === 0 ? 0 : text.length <= single ? 1 : Math.ceil(text.length / multi);
  return { text, encoding, warnings, segments };
}

export function AdminBulkMessagingPanel() {
  const toast = useToast();
  const [channel, setChannel] = useState<'sms' | 'whatsapp' | 'email'>('sms');
  const [status, setStatus] = useState<MessagingStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);

  // Audience targeting
  const [audienceMode, setAudienceMode] = useState<'registry' | 'manual'>('registry');
  const [scheme, setScheme] = useState<string>('');
  const [facility, setFacility] = useState<string>('');
  const [lga, setLga] = useState<string>('');
  const [ward, setWard] = useState<string>('');
  const [enrolleeStatus, setEnrolleeStatus] = useState<string>('ACTIVE');
  const [entityType, setEntityType] = useState<string>('');
  const [category, setCategory] = useState<string>('');
  const [gender, setGender] = useState<string>('');
  const [limit, setLimit] = useState<number>(500);
  const [manualRecipients, setManualRecipients] = useState('');
  const [useAllEmailContacts, setUseAllEmailContacts] = useState(false);

  // SMS options
  const [smsRoute, setSmsRoute] = useState<'dnd' | 'generic'>('dnd');
  const [senderId, setSenderId] = useState('PLASCHEMA');
  const [preserveUnicode, setPreserveUnicode] = useState(false);
  const [message, setMessage] = useState('');

  // WhatsApp options
  const [waMode, setWaMode] = useState<'template' | 'text'>('template');
  const [waTemplateId, setWaTemplateId] = useState('');
  const [waDeviceId, setWaDeviceId] = useState('');
  const [waTemplateData, setWaTemplateData] = useState('{"1":"Enrollee"}');
  const [waMediaUrl, setWaMediaUrl] = useState('');

  // Email options
  const [emailSubject, setEmailSubject] = useState('PLASCHEMA Enrollee Notice');

  // Execution state
  const [busy, setBusy] = useState(false);
  const [previewResult, setPreviewResult] = useState<any>(null);
  const [sendResult, setSendResult] = useState<any>(null);

  const loadStatus = async () => {
    setLoadingStatus(true);
    try {
      const res = await apiFetch(`${API_URL}/api/messaging/termii/status`);
      if (res.ok) {
        const data = await res.json();
        setStatus(data);
        if (data?.defaultSenderId) setSenderId(data.defaultSenderId);
      }
    } catch {
      // non-fatal
    } finally {
      setLoadingStatus(false);
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

  const smsInspection = useMemo(
    () => inspectSmsClient(message, preserveUnicode),
    [message, preserveUnicode],
  );

  const parseList = (raw: string) =>
    raw
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const dispatch = async (dryRun: boolean) => {
    setBusy(true);
    if (dryRun) setPreviewResult(null);
    else setSendResult(null);

    try {
      let endpoint = `${API_URL}/api/messaging/termii/sms/bulk`;
      let payload: Record<string, unknown> = {};

      if (channel === 'sms') {
        if (!message.trim()) {
          toast.error('Enter an SMS message first.');
          setBusy(false);
          return;
        }
        payload = {
          message: message.trim(),
          from: senderId.trim() || undefined,
          channel: smsRoute,
          preserveUnicode,
          dryRun,
          ...(audienceMode === 'manual'
            ? { recipients: parseList(manualRecipients) }
            : {
                scheme: scheme || undefined,
                facility: facility.trim() || undefined,
                lga: lga || undefined,
                ward: ward.trim() || undefined,
                status: enrolleeStatus || undefined,
                entityType: entityType || undefined,
                category: category.trim() || undefined,
                gender: gender || undefined,
                limit,
              }),
        };
      } else if (channel === 'whatsapp') {
        endpoint = `${API_URL}/api/messaging/termii/whatsapp/bulk`;
        let parsedData: Record<string, string | number> = {};
        if (waMode === 'template') {
          try {
            parsedData = waTemplateData.trim() ? JSON.parse(waTemplateData) : {};
          } catch {
            toast.error('Template variables must be valid JSON, e.g. {"1":"Enrollee"}.');
            setBusy(false);
            return;
          }
        }
        payload = {
          ...(waMode === 'template'
            ? { templateId: waTemplateId.trim(), templateData: parsedData, deviceId: waDeviceId.trim() || undefined }
            : { message: message.trim() }),
          mediaUrl: waMediaUrl.trim() || undefined,
          dryRun,
          ...(audienceMode === 'manual'
            ? { recipients: parseList(manualRecipients) }
            : {
                scheme: scheme || undefined,
                facility: facility.trim() || undefined,
                lga: lga || undefined,
                ward: ward.trim() || undefined,
                status: enrolleeStatus || undefined,
                entityType: entityType || undefined,
                category: category.trim() || undefined,
                gender: gender || undefined,
                limit,
              }),
        };
      } else {
        endpoint = `${API_URL}/api/messaging/termii/email/bulk`;
        payload = {
          subject: emailSubject.trim(),
          message: message.trim(),
          dryRun,
          ...(useAllEmailContacts
            ? { useAllContacts: true, limit }
            : { recipients: parseList(manualRecipients) }),
        };
      }

      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.message || 'Request failed');
        return;
      }
      if (dryRun) {
        setPreviewResult(data);
        toast.success('Dry-run preview ready.');
      } else {
        setSendResult(data);
        if (data?.ok) {
          toast.success(`Dispatched to ${data.totalSent} recipient(s).`);
          loadStatus();
        } else {
          toast.error(data?.errors?.[0] || 'Dispatch completed with warnings.');
        }
      }
    } catch {
      toast.error('Network error while contacting messaging service.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Live Gateway Status Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-[#5a7375] dark:text-[#a8c6c2]">
              Termii Wallet
            </span>
            <button
              onClick={loadStatus}
              className="text-xs text-brand-700 dark:text-brand-300 hover:underline flex items-center gap-1"
              disabled={loadingStatus}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
          <p className="mt-1 text-xl font-bold text-[#0e2a2d] dark:text-white">
            {status?.configured
              ? status.balance !== undefined
                ? `${status.currency || 'NGN'} ${status.balance.toLocaleString()}`
                : 'Connected'
              : 'Not Configured'}
          </p>
          <p className="text-xs text-[#5a7375] dark:text-[#a8c6c2] mt-1">
            Sender ID: <span className="font-semibold">{status?.defaultSenderId || 'PLASCHEMA'}</span>{' '}
            {status?.configured &&
              (status.senderIdApproved ? (
                <span className="text-emerald-700 dark:text-emerald-300 font-semibold">(Approved)</span>
              ) : (
                <span className="text-amber-700 dark:text-amber-300 font-semibold">(Pending approval on Termii)</span>
              ))}
          </p>
        </div>

        <div className="rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-card p-4">
          <span className="text-xs font-semibold uppercase tracking-wide text-[#5a7375] dark:text-[#a8c6c2]">
            Termii WhatsApp
          </span>
          <p className="mt-1 text-base font-bold text-[#0e2a2d] dark:text-white">
            {status?.whatsappDeviceConfigured ? 'Device ID Connected' : 'Direct / Needs Device ID'}
          </p>
          <p className="text-xs text-[#5a7375] dark:text-[#a8c6c2] mt-1">
            Approved WhatsApp templates activate once your WhatsApp Business account is linked.
          </p>
        </div>

        <div className="rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-card p-4">
          <span className="text-xs font-semibold uppercase tracking-wide text-[#5a7375] dark:text-[#a8c6c2]">
            Email Gateway
          </span>
          <p className="mt-1 text-base font-bold text-[#0e2a2d] dark:text-white">
            {status?.emailConfigured ? `Active (${status.emailProvider})` : 'Not Configured'}
          </p>
          <p className="text-xs text-[#5a7375] dark:text-[#a8c6c2] mt-1">
            {status?.emailConfigured
              ? 'HTTPS transactional email ready for bulk notices.'
              : 'Bulk email activates once an agency email sender is configured.'}
          </p>
        </div>
      </div>

      {/* Main Composer Card */}
      <div className="rounded-2xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-card p-6 space-y-5">
        {/* Channel Switcher */}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setChannel('sms');
              setPreviewResult(null);
              setSendResult(null);
            }}
            className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 border transition-colors ${
              channel === 'sms'
                ? 'bg-brand-600 text-white border-brand-600'
                : 'bg-paper-50 dark:bg-surface-raised text-[#0e2a2d] dark:text-white border-paper-300 dark:border-surface-border hover:border-brand-400'
            }`}
          >
            <Smartphone className="w-4 h-4" /> Bulk SMS (Termii)
          </button>
          <button
            type="button"
            onClick={() => {
              setChannel('whatsapp');
              setPreviewResult(null);
              setSendResult(null);
            }}
            className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 border transition-colors ${
              channel === 'whatsapp'
                ? 'bg-brand-600 text-white border-brand-600'
                : 'bg-paper-50 dark:bg-surface-raised text-[#0e2a2d] dark:text-white border-paper-300 dark:border-surface-border hover:border-brand-400'
            }`}
          >
            <MessageSquare className="w-4 h-4" /> WhatsApp (Termii)
          </button>
          <button
            type="button"
            onClick={() => {
              setChannel('email');
              setPreviewResult(null);
              setSendResult(null);
            }}
            className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 border transition-colors ${
              channel === 'email'
                ? 'bg-brand-600 text-white border-brand-600'
                : 'bg-paper-50 dark:bg-surface-raised text-[#0e2a2d] dark:text-white border-paper-300 dark:border-surface-border hover:border-brand-400'
            }`}
          >
            <Mail className="w-4 h-4" /> Bulk Email
          </button>
        </div>

        {/* Audience Section */}
        <div className="space-y-3 border-t border-paper-200 pt-4">
          <label className="block text-xs font-semibold uppercase tracking-wide text-[#3e5759] dark:text-[#c7dedb]">
            Recipients
          </label>
          {channel === 'email' ? (
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-sm text-[#0e2a2d] dark:text-white">
                <input
                  type="checkbox"
                  checked={useAllEmailContacts}
                  onChange={(e) => setUseAllEmailContacts(e.target.checked)}
                />
                Send to all organization contacts with an email address (up to {limit})
              </label>
              {!useAllEmailContacts && (
                <textarea
                  rows={3}
                  value={manualRecipients}
                  onChange={(e) => setManualRecipients(e.target.value)}
                  placeholder="Enter email addresses separated by commas or new lines..."
                  className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3.5 py-2.5 text-sm text-[#0e2a2d] dark:text-white"
                />
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex gap-3 text-sm">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={audienceMode === 'manual'}
                    onChange={() => setAudienceMode('manual')}
                  />
                  Manual Phone Numbers
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={audienceMode === 'registry'}
                    onChange={() => setAudienceMode('registry')}
                  />
                  PLASCHEMA Enrollee Registry (334,764 records)
                </label>
              </div>

              {audienceMode === 'manual' ? (
                <textarea
                  rows={3}
                  value={manualRecipients}
                  onChange={(e) => setManualRecipients(e.target.value)}
                  placeholder="08031234567, +2348061234567 (comma or newline separated — auto-formatted to 234... for Termii)"
                  className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3.5 py-2.5 text-sm text-[#0e2a2d] dark:text-white"
                />
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-xs text-[#5a7375] dark:text-[#a8c6c2] mb-1">Type of Enrolment (Scheme)</label>
                    <select
                      value={scheme}
                      onChange={(e) => setScheme(e.target.value)}
                      className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
                    >
                      <option value="">All Schemes</option>
                      <option value="BHCPF">BHCPF</option>
                      <option value="FORMAL">Formal Sector</option>
                      <option value="EQUITY">Equity</option>
                      <option value="INFORMAL">Informal Sector</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#5a7375] dark:text-[#a8c6c2] mb-1">Healthcare Facility</label>
                    <input
                      value={facility}
                      onChange={(e) => setFacility(e.target.value)}
                      placeholder="e.g. General Hospital Bukuru"
                      className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#5a7375] dark:text-[#a8c6c2] mb-1">LGA</label>
                    <select
                      value={lga}
                      onChange={(e) => setLga(e.target.value)}
                      className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
                    >
                      <option value="">All 17 LGAs</option>
                      {PLATEAU_LGAS.filter(Boolean).map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#5a7375] dark:text-[#a8c6c2] mb-1">Ward</label>
                    <input
                      value={ward}
                      onChange={(e) => setWard(e.target.value)}
                      placeholder="e.g. Gyel B, Naraguta"
                      className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#5a7375] dark:text-[#a8c6c2] mb-1">Enrolment Status</label>
                    <select
                      value={enrolleeStatus}
                      onChange={(e) => setEnrolleeStatus(e.target.value)}
                      className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
                    >
                      <option value="">Any Status</option>
                      <option value="ACTIVE">Active</option>
                      <option value="PENDING">Pending</option>
                      <option value="INACTIVE">Inactive</option>
                      <option value="NOT_ENROLLED">Not Enrolled</option>
                      <option value="DECLINED">Declined</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#5a7375] dark:text-[#a8c6c2] mb-1">Member Type</label>
                    <select
                      value={entityType}
                      onChange={(e) => setEntityType(e.target.value)}
                      className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
                    >
                      <option value="">All (Principals & Dependents)</option>
                      <option value="Principal">Principal</option>
                      <option value="Spouse">Spouse</option>
                      <option value="Child">Child</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#5a7375] dark:text-[#a8c6c2] mb-1">Category / Gender</label>
                    <div className="flex gap-2">
                      <input
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        placeholder="e.g. Pregnant, Elderly"
                        className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-2.5 py-2 text-sm text-[#0e2a2d] dark:text-white"
                      />
                      <select
                        value={gender}
                        onChange={(e) => setGender(e.target.value)}
                        className="rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-2 py-2 text-sm text-[#0e2a2d] dark:text-white"
                      >
                        <option value="">Sex</option>
                        <option value="Female">F</option>
                        <option value="Male">M</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-[#5a7375] dark:text-[#a8c6c2] mb-1">Max Recipients</label>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={limit}
                      onChange={(e) => setLimit(Number(e.target.value) || 500)}
                      className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Channel-Specific Settings & Body */}
        {channel === 'sms' && (
          <div className="space-y-4 border-t border-paper-200 pt-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#3e5759] dark:text-[#c7dedb] mb-1">
                  Sender ID (3–11 alphanumeric)
                </label>
                <input
                  value={senderId}
                  onChange={(e) => setSenderId(e.target.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 11))}
                  className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#3e5759] dark:text-[#c7dedb] mb-1">
                  Termii Route Channel
                </label>
                <select
                  value={smsRoute}
                  onChange={(e) => setSmsRoute(e.target.value as 'dnd' | 'generic')}
                  className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
                >
                  <option value="dnd">DND (Transactional — delivers 24/7 incl. DND lines)</option>
                  <option value="generic">Generic (Promotional — non-DND, 8am–8pm MTN)</option>
                </select>
              </div>
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 text-xs text-[#3e5759] dark:text-[#c7dedb] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preserveUnicode}
                    onChange={(e) => setPreserveUnicode(e.target.checked)}
                  />
                  Keep Unicode symbols (70 chars/page)
                </label>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#3e5759] dark:text-[#c7dedb] mb-1">
                SMS Message
              </label>
              <textarea
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Type your PLASCHEMA SMS notice here..."
                className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3.5 py-2.5 text-sm text-[#0e2a2d] dark:text-white"
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#5a7375] dark:text-[#a8c6c2]">
                <span>
                  Encoding: <strong>{smsInspection.encoding.toUpperCase()}</strong> ·{' '}
                  {smsInspection.text.length} chars ·{' '}
                  <strong>{smsInspection.segments} SMS page(s)</strong> per recipient
                </span>
                {smsInspection.warnings.length > 0 && (
                  <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 font-medium">
                    <AlertTriangle className="w-3.5 h-3.5" /> Auto-normalized for Termii GSM-7:{' '}
                    {smsInspection.warnings.join(', ')}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {channel === 'whatsapp' && (
          <div className="space-y-4 border-t border-paper-200 pt-4">
            <div className="flex gap-4 text-sm">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  checked={waMode === 'template'}
                  onChange={() => setWaMode('template')}
                />
                Meta-Approved Template (<code>/api/send/template</code>)
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  checked={waMode === 'text'}
                  onChange={() => setWaMode('text')}
                />
                Direct WhatsApp Message (<code>channel: whatsapp</code>)
              </label>
            </div>

            {waMode === 'template' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#3e5759] dark:text-[#c7dedb] mb-1">
                    Termii Template ID
                  </label>
                  <input
                    value={waTemplateId}
                    onChange={(e) => setWaTemplateId(e.target.value)}
                    placeholder="e.g. 1493-csdn3-ns34w-sd3434"
                    className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#3e5759] dark:text-[#c7dedb] mb-1">
                    WhatsApp Device ID (optional if set in env)
                  </label>
                  <input
                    value={waDeviceId}
                    onChange={(e) => setWaDeviceId(e.target.value)}
                    placeholder="Uses TERMII_WHATSAPP_DEVICE_ID if blank"
                    className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[#3e5759] dark:text-[#c7dedb] mb-1">
                    Template Variables (JSON)
                  </label>
                  <input
                    value={waTemplateData}
                    onChange={(e) => setWaTemplateData(e.target.value)}
                    className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm font-mono text-[#0e2a2d] dark:text-white"
                  />
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-[#3e5759] dark:text-[#c7dedb] mb-1">
                  WhatsApp Message
                </label>
                <textarea
                  rows={4}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Type your PLASCHEMA WhatsApp notice..."
                  className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3.5 py-2.5 text-sm text-[#0e2a2d] dark:text-white"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#3e5759] dark:text-[#c7dedb] mb-1">
                Optional Media URL (PDF / Image)
              </label>
              <input
                value={waMediaUrl}
                onChange={(e) => setWaMediaUrl(e.target.value)}
                placeholder="https://..."
                className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
              />
            </div>
          </div>
        )}

        {channel === 'email' && (
          <div className="space-y-4 border-t border-paper-200 pt-4">
            <div>
              <label className="block text-xs font-semibold text-[#3e5759] dark:text-[#c7dedb] mb-1">
                Email Subject
              </label>
              <input
                value={emailSubject}
                onChange={(e) => setEmailSubject(e.target.value)}
                className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3 py-2 text-sm text-[#0e2a2d] dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#3e5759] dark:text-[#c7dedb] mb-1">
                Email Body
              </label>
              <textarea
                rows={5}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Write the PLASCHEMA notice to email..."
                className="w-full rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised px-3.5 py-2.5 text-sm text-[#0e2a2d] dark:text-white"
              />
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => dispatch(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-raised hover:bg-paper-50 dark:hover:bg-surface-card text-[#0e2a2d] dark:text-white text-xs font-semibold transition-colors disabled:opacity-50"
          >
            <Eye className="w-4 h-4" /> Preview (Dry Run)
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => dispatch(false)}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold transition-colors shadow-sm disabled:opacity-50"
          >
            <Send className="w-4 h-4" />
            {busy
              ? 'Dispatching...'
              : channel === 'sms'
                ? 'Send Bulk SMS'
                : channel === 'whatsapp'
                  ? 'Send WhatsApp'
                  : 'Send Bulk Email'}
          </button>
        </div>

        {/* Dry-Run Preview Output */}
        {previewResult && (
          <div className="rounded-xl bg-paper-50 dark:bg-surface-raised border border-paper-300 dark:border-surface-border p-4 text-xs text-[#0e2a2d] dark:text-white space-y-1">
            <p className="font-semibold text-sm flex items-center gap-1.5">
              <Eye className="w-4 h-4 text-brand-700 dark:text-brand-300" /> Dry-Run Preview (Nothing Sent Yet)
            </p>
            <p>
              Valid unique recipients: <strong>{previewResult.validUniqueRecipients}</strong> ·
              Skipped invalid/placeholder: <strong>{previewResult.skippedInvalid}</strong>
            </p>
            {previewResult.encoding && (
              <p>
                Encoding: <strong>{previewResult.encoding}</strong> · Estimated segments:{' '}
                <strong>{previewResult.totalEstimatedSegments}</strong> total (
                {previewResult.estimatedSegmentsPerRecipient} per recipient)
              </p>
            )}
            {previewResult.preparedText && (
              <p className="pt-1 font-mono bg-white dark:bg-surface-card border border-paper-200 dark:border-surface-border rounded-lg p-2 whitespace-pre-wrap">
                {previewResult.preparedText}
              </p>
            )}
          </div>
        )}

        {/* Live Dispatch Output */}
        {sendResult && (
          <div
            className={`rounded-xl border p-4 text-xs space-y-1 ${
              sendResult.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <p className="font-semibold text-sm flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" /> Dispatch Result
            </p>
            <p>
              Sent: <strong>{sendResult.totalSent ?? 0}</strong> / Requested:{' '}
              <strong>{sendResult.totalRequested ?? 0}</strong> · Skipped invalid:{' '}
              <strong>{sendResult.skippedInvalid ?? 0}</strong>
            </p>
            {Array.isArray(sendResult.errors) && sendResult.errors.length > 0 && (
              <ul className="list-disc pl-4 pt-1 space-y-0.5 text-red-700 dark:text-red-300">
                {sendResult.errors.map((e: string, idx: number) => (
                  <li key={idx}>{e}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
