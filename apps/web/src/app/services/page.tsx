'use client';

/**
 * What this agency offers, and where.
 *
 * These rows are not configuration in the ordinary sense — they are what the
 * AI reads out to an enrollee and the places it tells them to go. So the page
 * says, at every turn, what the consequence of a change is: a service switched
 * off stops being offered, an LGA with no location means the AI will not ask
 * which office, and an agency with no services at all cannot register anyone.
 *
 * Writing is OWNER/ADMIN. The API enforces that; this page does not hide the
 * buttons, it surfaces the refusal — a disabled control that never explains
 * itself is worse than a clear "you do not have permission".
 */

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { RoleNotice } from '@/components/RoleNotice';
import {
  Briefcase, MapPin, Plus, Trash2, AlertTriangle, RefreshCw,
  CheckCircle2, CircleSlash, Info,
} from 'lucide-react';

type Service = {
  id: string;
  name: string;
  description: string | null;
  matchPhrases: string[];
  isNoCost: boolean;
  requiresReview: boolean;
  isActive: boolean;
  sortOrder: number;
};

type Location = {
  id: string;
  name: string;
  kind: string | null;
  address: string | null;
  lga: string;
  isActive: boolean;
};

export default function ServiceCataloguePage() {
  const [services, setServices] = useState<Service[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [lgas, setLgas] = useState<string[]>([]);
  const [tab, setTab] = useState<'services' | 'locations'>('services');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [importSummary, setImportSummary] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, l, g] = await Promise.all([
        api.catalogue.listServices(),
        api.catalogue.listLocations(),
        api.catalogue.lgas(),
      ]);
      setServices(s ?? []);
      setLocations(l ?? []);
      setLgas(g?.lgas ?? []);
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function run(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setBusy(null);
    }
  }

  const activeServices = services.filter((s) => s.isActive).length;
  const lgasCovered = new Set(locations.filter((l) => l.isActive).map((l) => l.lga)).size;

  return (
    <div className="space-y-6">
      <RoleNotice path="/services" />
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Network · Accredited Providers</p>
          <h1 className="font-editorial text-[32px] leading-tight text-[#0e2a2d] dark:text-white mt-1">
            Facilities &amp; Services Directory
          </h1>
          <p className="text-sm text-[#3e5759] dark:text-[#94b3b0] mt-1">
            What the assistant offers enrollees, and the accredited facilities &amp; centres it directs them to.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={load}
            disabled={loading}
            className="whitespace-nowrap inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-[#dcebe8] hover:border-brand-300 dark:hover:border-brand-600 disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            onClick={() => { setImporting(true); setImportSummary(null); }}
            className="whitespace-nowrap inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-[#dcebe8] hover:border-brand-300 dark:hover:border-brand-600 transition-colors"
          >
            Import CSV
          </button>
          <button
            onClick={() => setAdding(true)}
            className="whitespace-nowrap inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-700 text-white shadow-sm transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            {tab === 'services' ? 'Add service' : 'Add location'}
          </button>
        </div>
      </header>

      {importing && (
        <div className="fixed inset-0 z-50 bg-[#082c2e]/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="card-base w-full max-w-xl p-6 space-y-4">
            <div>
              <p className="eyebrow">Bulk Import · Accredited Facilities</p>
              <h2 className="font-editorial text-2xl text-[#0e2a2d] dark:text-white mt-0.5">Import Accredited Facilities</h2>
              <p className="text-xs text-[#556b6d] dark:text-[#94b3b0] mt-1">
                Upload a <code className="font-mono">.csv</code> file or paste rows directly from PLASCHEMA&apos;s{' '}
                <strong>Comprehensive Facilities Information</strong> Excel sheet (
                <code className="font-mono">S/N, NAME OF FACILITY, PHONE NUMBER, EMAIL, CONTACT ADDRESS, LGA, WARD, SERVICES</code>
                ) or simple <code className="font-mono">Name, LGA, Tier, Address</code> format.
              </p>
            </div>
            <div>
              <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-paper-300 dark:border-surface-border bg-paper-50 dark:bg-surface-raised text-xs font-semibold cursor-pointer hover:border-brand-400">
                <span>Choose .csv file…</span>
                <input
                  type="file"
                  accept=".csv,.tsv,.txt"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    file.text().then((txt) => setCsvText(txt)).catch(() => {});
                  }}
                />
              </label>
            </div>
            <textarea
              rows={7}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={'S/N\tNAME OF FACILITY\tPHONE NUMBER\tEMAIL\tCONTACT ADDRESS\tLGA\tWARD\tSERVICES\n1\tNASARAWA MEDICAL CENTRE\t08036134454\tlily@example.com\tNo. 4B, Dogon Dutse, Jos\tJOS NORTH\t\tPRIMARY'}
              className="input-base font-mono text-xs"
            />
            {importSummary && (
              <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">{importSummary}</p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImporting(false)}
                className="px-4 py-2 rounded-xl border border-paper-300 dark:border-surface-border text-xs font-semibold"
              >
                Close
              </button>
              <button
                type="button"
                disabled={busy === 'import' || !csvText.trim()}
                onClick={() =>
                  run('import', async () => {
                    const splitRow = (line: string, delim: string): string[] => {
                      if (delim === '\t') return line.split('\t').map((s) => s.trim());
                      const cols: string[] = [];
                      let cur = '';
                      let inQuotes = false;
                      for (let i = 0; i < line.length; i++) {
                        const ch = line[i];
                        if (ch === '"') {
                          if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
                          else inQuotes = !inQuotes;
                        } else if (ch === ',' && !inQuotes) {
                          cols.push(cur.trim());
                          cur = '';
                        } else {
                          cur += ch;
                        }
                      }
                      cols.push(cur.trim());
                      return cols;
                    };

                    const rawLines = csvText
                      .split(/\r?\n/)
                      .map((l) => l.trim())
                      .filter(Boolean);
                    const delim = rawLines.some((l) => l.includes('\t')) ? '\t' : ',';
                    const parsed = rawLines.map((l) => splitRow(l, delim));

                    // Locate PLASCHEMA header row if present (e.g. "NAME OF FACILITY" + "LGA")
                    const headerIdx = parsed.findIndex((cols) => {
                      const joined = cols.map((c) => c.toUpperCase()).join('|');
                      return (joined.includes('NAME OF FACILITY') || joined.includes('FACILITY')) && joined.includes('LGA');
                    });

                    let rows: Array<{ name: string; lga: string; kind?: string; address?: string }> = [];
                    if (headerIdx >= 0) {
                      const hdr = parsed[headerIdx].map((c) => c.toUpperCase().trim());
                      const idxName = hdr.findIndex((h) => h.includes('NAME OF FACILITY') || h === 'NAME' || h === 'FACILITY');
                      const idxLga = hdr.findIndex((h) => h === 'LGA' || h.includes('LOCAL GOVERNMENT'));
                      const idxPhone = hdr.findIndex((h) => h.includes('PHONE'));
                      const idxAddr = hdr.findIndex((h) => h.includes('ADDRESS'));
                      const idxWard = hdr.findIndex((h) => h === 'WARD');
                      const idxSvc = hdr.findIndex((h) => h.includes('SERVICE') || h.includes('TIER') || h.includes('KIND'));

                      rows = parsed
                        .slice(headerIdx + 1)
                        .map((cols) => {
                          const name = (cols[idxName] || '').trim();
                          const lga = (cols[idxLga] || '').trim();
                          const svc = idxSvc >= 0 ? (cols[idxSvc] || '').trim() : '';
                          const addrParts = [
                            idxAddr >= 0 ? (cols[idxAddr] || '').trim() : '',
                            idxWard >= 0 && cols[idxWard]?.trim() ? `Ward: ${cols[idxWard].trim()}` : '',
                            idxPhone >= 0 && cols[idxPhone]?.trim() ? `Tel: ${cols[idxPhone].trim()}` : '',
                          ].filter(Boolean);
                          return {
                            name,
                            lga,
                            kind: svc || undefined,
                            address: addrParts.join(' · ') || undefined,
                          };
                        })
                        .filter((r) => r.name && r.lga);
                    } else {
                      rows = parsed
                        .filter((cols, idx) => !(idx === 0 && cols[0]?.toLowerCase() === 'name'))
                        .map((cols) => ({
                          name: cols[0] || '',
                          lga: cols[1] || '',
                          kind: cols[2] || undefined,
                          address: cols.slice(3).filter(Boolean).join(', ') || undefined,
                        }))
                        .filter((r) => r.name && r.lga);
                    }

                    if (rows.length === 0) {
                      setImportSummary(
                        'No facility rows detected. Ensure you uploaded a .csv/.tsv file (not raw .xlsx binary) with Name and LGA columns.'
                      );
                      return;
                    }
                    const res = await api.catalogue.bulkImportLocations(rows);
                    setImportSummary(
                      `Imported: ${res.created} added, ${res.updated} updated${res.failed ? `, ${res.failed} failed` : ''}.`
                    );
                    if (res.created > 0 || res.updated > 0) {
                      setTab('locations');
                    }
                    if (res.failed === 0) setCsvText('');
                  })
                }
                className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                {busy === 'import' ? 'Importing…' : 'Import Facilities'}
              </button>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30">
          <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 mt-0.5 flex-shrink-0" />
          <p className="text-xs text-rose-700 dark:text-rose-300">{error}</p>
        </div>
      )}

      {/* The consequence of an empty catalogue, stated rather than implied. */}
      {!loading && activeServices === 0 && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30">
          <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 mt-0.5 flex-shrink-0" />
          <p className="text-xs text-amber-800 dark:text-amber-200">
            <strong>No active services.</strong> The assistant cannot register anyone — it will pass
            an enrollee who asks to register to a colleague instead. Add a service to turn it on.
          </p>
        </div>
      )}

      {!loading && activeServices > 0 && lgasCovered < lgas.length && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/40">
          <Info className="w-4 h-4 text-slate-500 dark:text-slate-400 mt-0.5 flex-shrink-0" />
          <p className="text-xs text-slate-600 dark:text-slate-400">
            You have locations in <strong>{lgasCovered}</strong> of {lgas.length} LGAs. An enrollee in
            one of the others can still register — the assistant simply will not ask which office,
            and a colleague assigns one afterwards.
          </p>
        </div>
      )}

      <div className="flex items-center gap-1 border-b border-slate-200 dark:border-slate-800">
        <TabButton active={tab === 'services'} onClick={() => setTab('services')}>
          Services ({services.length})
        </TabButton>
        <TabButton active={tab === 'locations'} onClick={() => setTab('locations')}>
          Locations ({locations.length})
        </TabButton>
      </div>

      {loading && <p className="text-xs text-slate-500 dark:text-slate-400 py-8 text-center">Loading…</p>}

      {!loading && tab === 'services' && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {services.length === 0 && (
            <p className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
              Nothing yet. A service is what an enrollee registers for.
            </p>
          )}
          {services.map((s) => (
            <div key={s.id} className="px-4 py-3 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <Briefcase className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 flex-shrink-0" />
                  <span className="text-sm font-bold text-slate-900 dark:text-white">{s.name}</span>
                  {s.isNoCost && <Pill tone="green">No cost</Pill>}
                  {s.requiresReview && <Pill tone="amber">Needs review</Pill>}
                  {!s.isActive && <Pill tone="slate">Not offered</Pill>}
                </div>
                {s.description && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{s.description}</p>
                )}
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  {s.matchPhrases.length > 0
                    ? `Recognised from: ${s.matchPhrases.join(', ')}`
                    : 'No phrases — enrollees can still pick it by number.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => run(s.id, () => api.catalogue.updateService(s.id, { isActive: !s.isActive }))}
                  disabled={busy === s.id}
                  className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  {s.isActive ? 'Stop offering' : 'Offer'}
                </button>
                <DeleteButton
                  busy={busy === s.id}
                  label={s.name}
                  warning="Enrollees already registered for it keep their records — the name is stored on them, not a link to this row."
                  onConfirm={() => run(s.id, () => api.catalogue.deleteService(s.id))}
                />
              </div>
            </div>
          ))}
        </section>
      )}

      {!loading && tab === 'locations' && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {locations.length === 0 && (
            <p className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
              Nothing yet. A location is somewhere an enrollee is told to go.
            </p>
          )}
          {locations.map((l) => (
            <div key={l.id} className="px-4 py-3 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <MapPin className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 flex-shrink-0" />
                  <span className="text-sm font-bold text-slate-900 dark:text-white">{l.name}</span>
                  <Pill tone="slate">{l.lga}</Pill>
                  {!l.isActive && <Pill tone="slate">Not offered</Pill>}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  {[l.kind, l.address].filter(Boolean).join(' · ') || 'No further detail'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => run(l.id, () => api.catalogue.updateLocation(l.id, { isActive: !l.isActive }))}
                  disabled={busy === l.id}
                  className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  {l.isActive ? 'Stop offering' : 'Offer'}
                </button>
                <DeleteButton
                  busy={busy === l.id}
                  label={`${l.name} (${l.lga})`}
                  warning="Enrollees already assigned here keep their records."
                  onConfirm={() => run(l.id, () => api.catalogue.deleteLocation(l.id))}
                />
              </div>
            </div>
          ))}
        </section>
      )}

      {adding && tab === 'services' && (
        <AddServiceDialog onClose={() => setAdding(false)} onDone={async () => { setAdding(false); await load(); }} />
      )}
      {adding && tab === 'locations' && (
        <AddLocationDialog lgas={lgas} onClose={() => setAdding(false)} onDone={async () => { setAdding(false); await load(); }} />
      )}
    </div>
  );
}

function Pill({ tone, children }: { tone: 'green' | 'amber' | 'slate'; children: React.ReactNode }) {
  const cls = {
    green: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20',
    amber: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/20',
    slate: 'bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/20',
  }[tone];
  return <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${cls}`}>{children}</span>;
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`px-4 py-2.5 text-xs font-bold border-b-2 -mb-px transition-colors ${
        active
          ? 'border-brand-600 dark:border-brand-400 text-brand-700 dark:text-brand-300'
          : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
      }`}
    >
      {children}
    </button>
  );
}

/** Two-step, because removing a service changes what enrollees are offered. */
function DeleteButton({
  busy, label, warning, onConfirm,
}: { busy: boolean; label: string; warning: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  if (!armed) {
    return (
      <button
        onClick={() => setArmed(true)}
        disabled={busy}
        aria-label={`Remove ${label}`}
        className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-[10px] text-slate-500 dark:text-slate-400 max-w-[16rem]">{warning}</span>
      <button
        onClick={onConfirm}
        disabled={busy}
        className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50"
      >
        Remove
      </button>
      <button
        onClick={() => setArmed(false)}
        className="px-2 py-1.5 rounded-lg text-[11px] font-bold text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
      >
        Cancel
      </button>
    </div>
  );
}

const fieldCls =
  'w-full px-3 py-2.5 rounded-xl text-sm border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white placeholder:text-slate-400';
const labelCls = 'block text-[10px] uppercase tracking-wider font-bold text-slate-500 dark:text-slate-400 mb-1.5';

function Dialog({ title, intro, children, onClose, onSubmit, saving, error }: {
  title: string; intro: string; children: React.ReactNode;
  onClose: () => void; onSubmit: (e: React.FormEvent) => void; saving: boolean; error: string | null;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 max-h-[90vh] overflow-y-auto"
      >
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white">{title}</h2>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">{intro}</p>
        </div>
        {error && (
          <p className="text-[11px] text-rose-600 dark:text-rose-400 p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/30">{error}</p>
        )}
        {children}
        <div className="flex items-center justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-3 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-brand-600 hover:bg-brand-700 text-white shadow-md disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}

function AddServiceDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [phrases, setPhrases] = useState('');
  const [isNoCost, setIsNoCost] = useState(false);
  const [requiresReview, setRequiresReview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      await api.catalogue.createService({
        name: name.trim(),
        description: description.trim() || undefined,
        matchPhrases: phrases.split(',').map((p) => p.trim()).filter(Boolean),
        isNoCost,
        requiresReview,
      });
      onDone();
    } catch (e: any) {
      setErr(String(e?.message ?? e));
      setSaving(false);
    }
  }

  return (
    <Dialog
      title="Add a service"
      intro="What an enrollee can register for. The name is written on their record and read at a desk, so use the words the agency actually uses."
      onClose={onClose} onSubmit={submit} saving={saving} error={err}
    >
      <div>
        <label className={labelCls} htmlFor="svc-name">Service name</label>
        <input id="svc-name" className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Vehicle Licence Renewal" required />
      </div>
      <div>
        <label className={labelCls} htmlFor="svc-desc">Description (optional)</label>
        <input id="svc-desc" className={fieldCls} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Annual renewal for private vehicles." />
      </div>
      <div>
        <label className={labelCls} htmlFor="svc-phrases">Words that pick it, comma separated</label>
        <input id="svc-phrases" className={fieldCls} value={phrases} onChange={(e) => setPhrases(e.target.value)} placeholder="vehicle, licence, renew my car" />
        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
          What an enrollee might say. Leave blank and they can still choose it by number from the list.
        </p>
      </div>
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input type="checkbox" checked={isNoCost} onChange={(e) => setIsNoCost(e.target.checked)} className="mt-0.5" />
        <span className="text-xs text-slate-700 dark:text-slate-300">
          <strong>Free to the enrollee.</strong> Tick only if they pay nothing — this decides whether
          the assistant asks for payment, and it is taken from here, not from the name.
        </span>
      </label>
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input type="checkbox" checked={requiresReview} onChange={(e) => setRequiresReview(e.target.checked)} className="mt-0.5" />
        <span className="text-xs text-slate-700 dark:text-slate-300">
          <strong>Needs a person to approve it.</strong> The registration is recorded as awaiting
          review rather than completed on the call.
        </span>
      </label>
    </Dialog>
  );
}

function AddLocationDialog({ lgas, onClose, onDone }: { lgas: string[]; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [lga, setLga] = useState(lgas[0] ?? '');
  const [kind, setKind] = useState('');
  const [address, setAddress] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      await api.catalogue.createLocation({
        name: name.trim(),
        lga,
        kind: kind.trim() || undefined,
        address: address.trim() || undefined,
      });
      onDone();
    } catch (e: any) {
      setErr(String(e?.message ?? e));
      setSaving(false);
    }
  }

  return (
    <Dialog
      title="Add a location"
      intro="Somewhere an enrollee is told to go. The assistant offers only the locations in the LGA they say they live in."
      onClose={onClose} onSubmit={submit} saving={saving} error={err}
    >
      <div>
        <label className={labelCls} htmlFor="loc-name">Location name</label>
        <input id="loc-name" className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Jos North Area Office" required />
      </div>
      <div>
        {/* Chosen from the State's own list, never typed. A misspelled LGA
            stores an office the assistant can never match an enrollee to. */}
        <label className={labelCls} htmlFor="loc-lga">Local Government Area</label>
        <select id="loc-lga" className={fieldCls} value={lga} onChange={(e) => setLga(e.target.value)} required>
          {lgas.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      </div>
      <div>
        <label className={labelCls} htmlFor="loc-kind">What kind of place (optional)</label>
        <input id="loc-kind" className={fieldCls} value={kind} onChange={(e) => setKind(e.target.value)} placeholder="Area Office" />
      </div>
      <div>
        <label className={labelCls} htmlFor="loc-address">Address (optional)</label>
        <input id="loc-address" className={fieldCls} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="12 Ahmadu Bello Way, Jos" />
      </div>
      <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-start gap-1.5">
        <CheckCircle2 className="w-3.5 h-3.5 mt-px flex-shrink-0 text-slate-500 dark:text-slate-400" />
        The same place can be added under more than one LGA if it serves them all.
      </p>
      <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-start gap-1.5">
        <CircleSlash className="w-3.5 h-3.5 mt-px flex-shrink-0 text-slate-500 dark:text-slate-400" />
        An LGA with no location is not a problem — the assistant just will not ask which office.
      </p>
    </Dialog>
  );
}
