/**
 * Deterministic In-Memory PLASCHEMA Accredited Facility Index (Fast-Path).
 *
 * Loaded ONCE at module startup from data/plaschema-facilities.json (verified
 * from COMPREHENSIVE_FACILITY_DATA.xlsx, stripped of private bank details).
 * Answers accredited facility queries in < 10 ms ahead of Qdrant vector RAG,
 * returning spoken-ready, follow-up-complete payloads (top 3 + total count,
 * addresses, phone numbers, and services).
 */

import * as fs from 'fs';
import * as path from 'path';
import { normalizePlaschemaAsrQuery } from './plaschema-asr-normalizer';
import { resolvePlateauLocation } from './plaschema-locations';

export interface FacilityRecord {
  name: string;
  lga: string;
  ward: string | null;
  address: string | null;
  phone: string | null;
  services: string[];
  /** Pre-computed lowercase search blob for < 2 ms matching. */
  searchText: string;
}

export interface FacilityFastPathResult {
  matched: boolean;
  speak: string;
  totalCount: number;
  lgaLabel: string | null;
  categoryLabel: string | null;
  facilities: Array<{
    name: string;
    lga: string;
    address: string | null;
    phone: string | null;
    services: string[];
  }>;
}

/**
 * Mandatory NON_FACILITY_RE exclusion guard.
 * Never let a facility directory lookup hijack complaints, emergencies,
 * enrolment status checks, lost cards, or premium/pricing questions.
 */
export const NON_FACILITY_RE =
  /\b(complain|complaint|extort|extortion|illegal\s+fee|demanded\s+(?:cash|money)|refused\s+to\s+treat|turned\s+(?:me|us)\s+away|rude|negligence|stock\s*out|out\s+of\s+stock|bleeding|unconscious|accident|dying|emergency|chest\s+pain|lost\s+(?:my\s+)?(?:plaschema\s+|id\s+|insurance\s+)?card|replace\s+(?:my\s+)?(?:plaschema\s+|id\s+|insurance\s+)?card|check\s+(?:my\s+)?(?:enrol(?:l)?ment\s+)?status|payment\s+failed|how\s+much\s+is\s+(?:the\s+)?(?:plan|premium|informal|formal)|refund|report\s+a\s+facility|lodge\s+a\s+complaint)\b/i;

/** Positive intent signals indicating the caller wants accredited facilities. */
const FACILITY_INTENT_RE =
  /\b(facilit(?:y|ies)|hospital|hospitals|clinic|clinics|phc|phcs|pharmac(?:y|ies)|laboratory|laboratories|lab|labs|dental|dentist|maternity|obstetrics|gynaecology|ophthalmology|optometry|audiology|radiology|paediatrics|surgery|accredited|provider|providers|health\s*cent(?:re|er)|medical\s*cent(?:re|er)|where\s+can\s+i\s+(?:go|get\s+treated|use\s+my\s+card))\b/i;

const SERVICE_FILTERS: ReadonlyArray<{ label: string; queryRe: RegExp; serviceRe: RegExp }> = [
  { label: 'pharmacy', queryRe: /\bpharmac(?:y|ies)\b/i, serviceRe: /\bPHARMACY\b/i },
  { label: 'laboratory', queryRe: /\b(?:laboratory|laboratories|lab|labs)\b/i, serviceRe: /\bLABORATORY\b/i },
  { label: 'dental', queryRe: /\bdental\b/i, serviceRe: /\bDENTAL\b/i },
  { label: 'maternity and obstetrics', queryRe: /\b(?:maternity|antenatal|delivery|obstetrics|gynaecology)\b/i, serviceRe: /\bOBSTETRICS|GYNAECOLOGY\b/i },
  { label: 'surgery', queryRe: /\bsurger(?:y|ies)\b/i, serviceRe: /\bSURGERY\b/i },
  { label: 'paediatrics', queryRe: /\b(?:paediatric|paediatrics|pediatric|children)\b/i, serviceRe: /\bPAEDIATRICS\b/i },
  { label: 'eye care and ophthalmology', queryRe: /\b(?:ophthalmology|optometry|eye)\b/i, serviceRe: /\bOPHTHALMOLOGY|OPTOMETRY\b/i },
  { label: 'radiology and scans', queryRe: /\b(?:radiology|x-?ray|scan|ultrasound)\b/i, serviceRe: /\bRADIOLOGY\b/i },
  { label: 'physiotherapy', queryRe: /\bphysiotherapy\b/i, serviceRe: /\bPHYSIOTHERAPY\b/i },
  { label: 'orthopaedics', queryRe: /\borthopaedics?\b/i, serviceRe: /\bORTHOPAEDIC\b/i },
  { label: 'ENT', queryRe: /\b(?:ent|ear\s+nose|audiology)\b/i, serviceRe: /\bENT|AUDIOLOGY\b/i },
  { label: 'psychiatry', queryRe: /\b(?:psychiatry|mental\s+health)\b/i, serviceRe: /\bPSYCHIATRY\b/i },
];

let cachedFacilities: FacilityRecord[] | null = null;

function resolveDataPath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'data/plaschema-facilities.json'),
    path.resolve(process.cwd(), '../../data/plaschema-facilities.json'),
    path.resolve(__dirname, '../../../../data/plaschema-facilities.json'),
    path.resolve(__dirname, '../../../../../data/plaschema-facilities.json'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function loadPlaschemaFacilities(): FacilityRecord[] {
  if (cachedFacilities) return cachedFacilities;
  const filePath = resolveDataPath();
  if (!filePath) {
    cachedFacilities = [];
    return cachedFacilities;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const rawList: any[] = Array.isArray(parsed?.facilities) ? parsed.facilities : [];
    cachedFacilities = rawList.map((r) => {
      const services: string[] = Array.isArray(r.services) ? r.services.map(String) : ['PRIMARY'];
      return {
        name: String(r.name ?? '').trim(),
        lga: String(r.lga ?? '').trim(),
        ward: r.ward ? String(r.ward).trim() : null,
        address: r.address ? String(r.address).trim() : null,
        phone: r.phone ? String(r.phone).trim() : null,
        services,
        searchText: [r.name, r.lga, r.ward, r.address, ...services].filter(Boolean).join(' ').toLowerCase(),
      };
    });
  } catch {
    cachedFacilities = [];
  }
  return cachedFacilities;
}

function titleCaseName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(Ltd|Phc|Ent|Gra|Nimg|Ecwa|Juth|Fmc)\b/gi, (m) => m.toUpperCase());
}

/**
 * The services in the order they are spoken: the one the caller asked for
 * first, so a hospital given for "a pharmacy" is heard to have one (11 Dec
 * 2026: "Parkview … offering primary, obstetrics & gynaecology, paediatrics"
 * was the answer to a pharmacy question).
 */
function servicesToSpeak(f: FacilityRecord, asked: RegExp | null): string[] {
  if (!asked) return f.services;
  return [...f.services.filter((s) => asked.test(s)), ...f.services.filter((s) => !asked.test(s))];
}

function formatFacilityForSpeech(f: FacilityRecord, asked: RegExp | null = null): string {
  const parts: string[] = [titleCaseName(f.name)];
  if (f.address) parts.push(`located at ${f.address}`);
  else if (f.lga) parts.push(`in ${f.lga}`);
  if (f.services.length > 0) {
    const svc = servicesToSpeak(f, asked).slice(0, 3).map((s) => s.toLowerCase()).join(', ');
    parts.push(`offering ${svc}`);
  }
  if (f.phone) parts.push(`phone ${f.phone.split(',')[0].trim()}`);
  return parts.join(', ');
}

/**
 * Deterministic fast-path lookup for PLASCHEMA accredited facilities.
 * Returns null when the query is outside facility lookup scope or blocked by NON_FACILITY_RE.
 */
export function searchPlaschemaFacilitiesFastPath(rawQuery: string): FacilityFastPathResult | null {
  const normalized = normalizePlaschemaAsrQuery(rawQuery);
  if (!normalized || NON_FACILITY_RE.test(normalized)) return null;

  const facilities = loadPlaschemaFacilities();
  if (facilities.length === 0) return null;

  const loc = resolvePlateauLocation(normalized);
  const serviceFilter = SERVICE_FILTERS.find((s) => s.queryRe.test(normalized)) ?? null;

  // Check for direct facility name lookup (e.g. "Is Focus Hospital accredited?", "Nasarawa Medical Centre")
  const tokens = normalized
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(
      (t) =>
        t.length >= 3 &&
        ![
          'the', 'and', 'for', 'are', 'there', 'any', 'near', 'around', 'with', 'that', 'this',
          'what', 'which', 'where', 'show', 'list', 'find', 'give', 'tell', 'about', 'can', 'use',
          'plaschema', 'accredited', 'facility', 'facilities', 'hospital', 'hospitals', 'clinic',
          'clinics', 'pharmacy', 'pharmacies', 'centre', 'center', 'medical', 'health', 'plateau',
          'state', 'lga', 'jos', 'north', 'south', 'east', 'west', 'phone', 'number', 'address',
        ].includes(t),
    );

  // If the query mentions a distinctive facility name token (even without LGA), try exact/name match first
  if (tokens.length > 0) {
    // A place word in a name ("pharmacy near Bukuru" and Bukuru Specialist
    // Hospital) is not a match for a different kind of facility: the kind the
    // caller asked for still applies.
    const nameMatches = facilities.filter((f) => {
      const lowerName = f.name.toLowerCase();
      if (serviceFilter && !f.services.some((s) => serviceFilter.serviceRe.test(s))) return false;
      return tokens.every((t) => lowerName.includes(t)) || (tokens.length >= 2 && tokens.filter((t) => lowerName.includes(t)).length >= 2);
    });
    if (nameMatches.length > 0 && nameMatches.length <= 5) {
      const top = nameMatches.slice(0, 3);
      const summary = top.map((f) => formatFacilityForSpeech(f, serviceFilter?.serviceRe ?? null)).join('. ');
      const prefix =
        nameMatches.length === 1
          ? `Yes, ${titleCaseName(top[0].name)} is a PLASCHEMA-accredited facility`
          : `PLASCHEMA has ${nameMatches.length} matching accredited facilities`;
      return {
        matched: true,
        speak: `${prefix}: ${summary}. Always carry your PLASCHEMA ID card when visiting.`,
        totalCount: nameMatches.length,
        lgaLabel: top[0].lga || null,
        categoryLabel: serviceFilter?.label ?? null,
        facilities: top.map(({ name, lga, address, phone, services }) => ({ name, lga, address, phone, services })),
      };
    }
  }

  // Must have explicit facility intent to run LGA / service / broad directory lookup
  if (!FACILITY_INTENT_RE.test(normalized)) return null;

  let filtered = facilities;

  if (loc.lgas.length > 0) {
    const lgaSet = new Set(loc.lgas.map((l) => l.toLowerCase()));
    filtered = filtered.filter((f) => lgaSet.has(f.lga.toLowerCase()));
    // If a specific community was mentioned, prioritize facilities whose address/name mentions that community
    if (loc.community) {
      const commLower = loc.community.toLowerCase();
      const commHits = filtered.filter((f) => f.searchText.includes(commLower));
      if (commHits.length > 0) {
        filtered = [...commHits, ...filtered.filter((f) => !commHits.includes(f))];
      }
    }
  }

  if (serviceFilter) {
    filtered = filtered.filter((f) => f.services.some((s) => serviceFilter.serviceRe.test(s)));
    // A place that is only what was asked for (a pharmacy, a laboratory) comes
    // before a hospital that also has one: a caller asking for a pharmacy wants
    // somewhere to fill a prescription. A community the caller named still
    // comes before both.
    const only = (f: FacilityRecord) => f.services.every((s) => serviceFilter.serviceRe.test(s));
    filtered = [...filtered.filter(only), ...filtered.filter((f) => !only(f))];
    if (loc.community) {
      const commLower = loc.community.toLowerCase();
      const inCommunity = (f: FacilityRecord) => f.searchText.includes(commLower);
      filtered = [...filtered.filter(inCommunity), ...filtered.filter((f) => !inCommunity(f))];
    }
  }

  const lgaLabel = loc.community
    ? `${loc.community} (${loc.lgas[0]})`
    : loc.ambiguousJos
      ? 'Jos North and Jos South'
      : loc.lgas.length > 0
        ? loc.lgas.join(' and ')
        : null;

  if (filtered.length === 0) {
    if (lgaLabel && serviceFilter) {
      return {
        matched: true,
        speak: `I do not have a dedicated ${serviceFilter.label} listed in ${lgaLabel} in the current directory. You can visit your registered primary healthcare facility for a referral, or I can book a desk officer callback to confirm the nearest accredited option.`,
        totalCount: 0,
        lgaLabel,
        categoryLabel: serviceFilter.label,
        facilities: [],
      };
    }
    return null;
  }

  // Broad query with no LGA and no specific service: give a crisp 15-second guided highlight
  if (!lgaLabel && !serviceFilter) {
    return {
      matched: true,
      speak: `PLASCHEMA has ${facilities.length} accredited facilities in our verified register across all 17 LGAs of Plateau State, including primary healthcare centres, general and teaching hospitals, accredited pharmacies, laboratories, and dental clinics. Tell me your LGA or community — for example Jos North, Jos South, Mangu, Pankshin, or Shendam — and whether you need a hospital, pharmacy, or lab, and I will read out the nearest ones.`,
      totalCount: facilities.length,
      lgaLabel: null,
      categoryLabel: null,
      facilities: facilities.slice(0, 3).map(({ name, lga, address, phone, services }) => ({ name, lga, address, phone, services })),
    };
  }

  const top3 = filtered.slice(0, 3);
  const what = serviceFilter ? `${serviceFilter.label} facilities` : 'accredited facilities';
  const where = lgaLabel ? ` in ${lgaLabel}` : ' across Plateau State';
  const countLine =
    filtered.length === 1
      ? `PLASCHEMA has 1 accredited ${serviceFilter ? serviceFilter.label : 'facility'}${where}`
      : `PLASCHEMA has ${filtered.length} ${what}${where}. Here are the first ${top3.length}`;
  const listText = top3.map((f) => formatFacilityForSpeech(f, serviceFilter?.serviceRe ?? null)).join('. ');
  const moreHint = filtered.length > 3 ? ` Would you like to hear more options in ${lgaLabel || 'this category'}?` : '';

  return {
    matched: true,
    speak: `${countLine}: ${listText}.${moreHint}`,
    totalCount: filtered.length,
    lgaLabel,
    categoryLabel: serviceFilter?.label ?? null,
    facilities: top3.map(({ name, lga, address, phone, services }) => ({ name, lga, address, phone, services })),
  };
}
