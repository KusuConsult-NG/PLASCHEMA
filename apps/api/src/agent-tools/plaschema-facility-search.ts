/**
 * Deterministic In-Memory PLASCHEMA Accredited Facility Index (Fast-Path).
 *
 * Loaded ONCE at module startup from data/plaschema-facilities.json (verified
 * from COMPREHENSIVE_FACILITY_DATA.xlsx, stripped of private bank details).
 * Answers accredited facility queries in < 10 ms ahead of Qdrant vector RAG,
 * returning spoken-ready payloads that hold every facility that answers
 * (how many are said at once: full-answers.ts).
 */

import * as fs from 'fs';
import * as path from 'path';
import { ALL_AT_ONCE, MAIN_ONES, WITH_DETAILS } from './full-answers';
import { normalizePlaschemaAsrQuery } from './plaschema-asr-normalizer';
import { communitiesNamed, resolvePlateauLocation } from './plaschema-locations';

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
  /** The rest of a list too long for one reply (name and place), for when the caller asks for them. */
  others: string[];
}

/**
 * Mandatory NON_FACILITY_RE exclusion guard.
 * Never let a facility directory lookup hijack complaints, emergencies,
 * enrolment status checks, lost cards, or premium/pricing questions.
 */
export const NON_FACILITY_RE =
  /\b(complain|complaint|extort|extortion|illegal\s+fee|demanded\s+(?:cash|money)|refused\s+to\s+treat|turned\s+(?:me|us)\s+away|rude|negligence|stock\s*out|out\s+of\s+stock|bleeding|unconscious|accident|dying|emergency|chest\s+pain|lost\s+(?:my\s+)?(?:plaschema\s+|id\s+|insurance\s+)?card|replace\s+(?:my\s+)?(?:plaschema\s+|id\s+|insurance\s+)?card|check\s+(?:my\s+)?(?:enrol(?:l)?ment\s+)?status|payment\s+failed|how\s+much\s+is\s+(?:the\s+)?(?:plan|premium|informal|formal)|refund|report\s+a\s+facility|(?:change|switch)\s+(?:my|our|the|to\s+another)\b|(?:become|becoming|join|register\s+(?:my|our))\b.{0,30}\b(?:provider|facility|hospital|clinic|pharmacy|network)|go\s+to\s+any\s+hospital|lodge\s+a\s+complaint)\b/i;

/** Positive intent signals indicating the caller wants accredited facilities. */
const FACILITY_INTENT_RE =
  /\b(facilit(?:y|ies)|hospital|hospitals|clinic|clinics|phc|phcs|pharmac(?:y|ies)|laboratory|laboratories|lab|labs|dental|dentist|maternity|obstetrics|gynaecology|ophthalmology|optometry|audiology|radiology|paediatrics|surgery|accredited|provider|providers|health\s*cent(?:re|er)|medical\s*cent(?:re|er)|where\s+can\s+i\s+(?:go|get\s+(?:treated|an?\s+(?:x-?ray|scan|ultrasound))|use\s+my\s+card))\b/i;

/**
 * What is covered, referrals and rights: questions the policy documents answer, whatever hospital or service is named in
 * them ("Is dental covered?"). Practice callers, 24 Dec 2026, got lists of hospitals, then "I don't have that information".
 */
const COVER_QUESTION_RE = /\b(cover(?:s|ed|age)?|includes?|included|benefits?|exclu\w+|referral|rights?|refus\w+)\b/i;
/** Asked for a place to go, not for a rule. */
const WHERE_TO_GO_RE = /\b(which|where|near(?:est|by|er)?|closest|around|list|names?\s+of|how\s+many)\b/i;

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

/** Places a caller asking for a hospital does not mean: only a pharmacy, a laboratory or a scan centre. */
const HOSPITAL_RE = /\b(?:hospitals?|clinics?|medical\s*cent(?:re|er)s?|health\s*cent(?:re|er)s?)\b/i;
const treatsPatients = (f: FacilityRecord) => !f.services.every((s) => /^(?:PHARMACY|LABORATORY|RADIOLOGY)$/i.test(s));

/** The kind of service asked for; two asked for together ("pharmacies and laboratories") are both looked for. */
function askedService(q: string): { label: string; serviceRe: RegExp } | null {
  const asked = SERVICE_FILTERS.filter((s) => s.queryRe.test(q));
  // "hospitals and pharmacies": everything, not only the pharmacies.
  if (!asked.length || /\b(?:hospitals?|clinics?)\s*(?:,|and|or)\s*(?:a\s+)?(?:pharmac|lab)|\b(?:pharmac(?:y|ies)|lab\w*)\s*(?:,|and|or)\s*(?:a\s+)?(?:hospitals?|clinics?)\b/i.test(q)) return null;
  if (asked.length === 1) return asked[0];
  return { label: asked.map((s) => s.label).join(' and '), serviceRe: new RegExp(asked.map((s) => s.serviceRe.source).join('|'), 'i') };
}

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
    .replace(/(^|[^a-z'’])([a-z])/g, (_m, before, letter) => before + letter.toUpperCase())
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

/** The register ends some addresses with a full stop, which would be doubled. */
const spokenAddress = (f: FacilityRecord) => (f.address || f.lga).replace(/[.\s]+$/, '');

function formatFacilityForSpeech(f: FacilityRecord, asked: RegExp | null = null): string {
  const parts: string[] = [titleCaseName(f.name)];
  if (f.address) parts.push(`located at ${spokenAddress(f)}`);
  else if (f.lga) parts.push(`in ${f.lga}`);
  if (f.services.length > 0) {
    const svc = servicesToSpeak(f, asked).slice(0, 3).map((s) => s.toLowerCase()).join(', ');
    parts.push(`offering ${svc}`);
  }
  if (f.phone) parts.push(`phone ${f.phone.split(',')[0].trim()}`);
  return parts.join(', ');
}

/** Name and place only: what a long list says about each. */
const shortForm = (f: FacilityRecord) => `${titleCaseName(f.name)}, ${spokenAddress(f)}`;

const publicFields = ({ name, lga, address, phone, services }: FacilityRecord) => ({ name, lga, address, phone, services });

/** Several places asked about: each is answered under its own name, with its share of a list too long to say whole. */
function inEachPlace(lgas: string[], found: FacilityRecord[], count: string, service: { label: string; serviceRe: RegExp } | null): FacilityFastPathResult {
  const share = found.length > ALL_AT_ONCE ? Math.max(1, Math.floor(MAIN_ONES / lgas.length)) : found.length;
  const said: FacilityRecord[] = [];
  const parts = lgas.map((lga) => {
    const here = found.filter((f) => f.lga.toLowerCase() === lga.toLowerCase());
    if (!here.length) return `None is listed in ${lga}`;
    const some = here.slice(0, share);
    said.push(...some);
    const list = some.map((f) => (found.length <= WITH_DETAILS ? formatFacilityForSpeech(f, service?.serviceRe ?? null) : shortForm(f))).join('; ');
    return `In ${lga}, ${some.length < here.length ? `${here.length}, among them` : here.length}: ${list}`;
  });
  return {
    matched: true,
    speak: `${count}. ${parts.join('. ')}.${said.length < found.length ? ' Which of these places is nearest to you?' : ''}`,
    totalCount: found.length,
    lgaLabel: lgas.join(', ').replace(/, ([^,]*)$/, ' and $1'),
    categoryLabel: service?.label ?? null,
    facilities: said.map(publicFields),
    others: found.filter((f) => !said.includes(f)).map(shortForm),
  };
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
  const serviceFilter = askedService(normalized);
  const hospitalsOnly = !serviceFilter && HOSPITAL_RE.test(normalized) && !/\b(?:pharmac|lab)/i.test(normalized);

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
          'you', 'your', 'please', 'want', 'need', 'have', 'get', 'got', 'one', 'some', 'all', 'our', 'from', 'could', 'would',
          'state', 'lga', 'jos', 'north', 'south', 'east', 'west', 'phone', 'number', 'address',
        ].includes(t),
    );

  // The place asked about is not a facility's name: "hospitals in Wase" found only General Hospital Wase, one of
  // the places there. It counts as a name only when the whole name was said ("Nasarawa Medical Centre").
  const placeWords = new Set([...loc.lgas, loc.community ?? '', ...communitiesNamed(normalized)].join(' ').toLowerCase().split(/[^a-z]+/));
  // Nor is the kind of service: "dental clinic" gave only the three with "dental" in their names.
  const nameTokens = tokens.filter((t) => !placeWords.has(t) && !SERVICE_FILTERS.some((s) => s.queryRe.test(t)));
  const plain = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const asked = plain(normalized);
  const saidInFull = facilities.filter((f) => asked.includes(plain(f.name)));

  // If the query mentions a distinctive facility name token (even without LGA), try exact/name match first
  if (nameTokens.length > 0 || saidInFull.length > 0) {
    // A place word in a name ("pharmacy near Bukuru" and Bukuru Specialist
    // Hospital) is not a match for a different kind of facility: the kind the
    // caller asked for still applies.
    const byToken = facilities.filter((f) => {
      // Whole words: "first" was found in "Firstcall" and pieces of a Hausa sentence in "Godiya" (24 Dec 2026).
      const name = plain(f.name);
      const has = (t: string) => name.includes(` ${t} `);
      if (serviceFilter && !f.services.some((s) => serviceFilter.serviceRe.test(s))) return false;
      return nameTokens.every(has) || (nameTokens.length >= 2 && nameTokens.filter(has).length >= 2);
    });
    const here = byToken.filter((f) => loc.lgas.includes(f.lga));
    // In the place named, or nowhere: a like-sounding name in another town is not what was asked for.
    const nameMatches = saidInFull.length > 0 ? saidInFull : loc.lgas.length > 0 && !/\b(?:accredited|approved)\b/i.test(normalized) ? here : here.length > 0 ? here : byToken;
    if (nameMatches.length > 0 && nameMatches.length <= 5) {
      const top = nameMatches;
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
        facilities: top.map(publicFields),
        others: [],
      };
    }
  }

  // Must have explicit facility intent to run LGA / service / broad directory lookup
  if (!FACILITY_INTENT_RE.test(normalized)) return null;
  if (COVER_QUESTION_RE.test(normalized) && loc.lgas.length === 0 && !WHERE_TO_GO_RE.test(normalized)) return null;

  let filtered = facilities;

  if (loc.lgas.length > 0) {
    const lgaSet = new Set(loc.lgas.map((l) => l.toLowerCase()));
    // The register gives one place only as "Jos", with no LGA: it belongs in an answer about Jos as a whole.
    filtered = filtered.filter((f) => lgaSet.has(f.lga.toLowerCase()) || (loc.ambiguousJos && !f.lga && /\bjos\b/i.test(f.address ?? '')));
  }

  if (serviceFilter) {
    filtered = filtered.filter((f) => f.services.some((s) => serviceFilter.serviceRe.test(s)));
    // A place that is only what was asked for (a pharmacy, a laboratory) comes
    // before a hospital that also has one: a caller asking for a pharmacy wants
    // somewhere to fill a prescription. A community the caller named still
    // comes before both.
    const only = (f: FacilityRecord) => f.services.every((s) => serviceFilter.serviceRe.test(s));
    filtered = [...filtered.filter(only), ...filtered.filter((f) => !only(f))];
  }

  if (hospitalsOnly) filtered = filtered.filter(treatsPatients);

  // A community the caller named is answered with its own facilities; the rest of the LGA is counted, not listed.
  const community = loc.community;
  const inCommunity = community ? filtered.filter((f) => f.searchText.includes(community.toLowerCase())) : [];
  const elsewhere = inCommunity.length > 0 ? filtered.filter((f) => !inCommunity.includes(f)) : [];
  if (inCommunity.length > 0) filtered = inCommunity;

  const lgaLabel = loc.community
    ? `${loc.community} (${loc.lgas[0]})`
    : loc.ambiguousJos
      ? 'Jos North and Jos South'
      : loc.lgas.length > 0
        ? loc.lgas.join(', ').replace(/, ([^,]*)$/, ' and $1')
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
        others: [],
      };
    }
    return null;
  }

  // Broad query with no LGA and no specific service: give a crisp 15-second guided highlight
  if (!lgaLabel && !serviceFilter) {
    return {
      matched: true,
      speak: `PLASCHEMA has about 200 accredited facilities across all 17 LGAs of Plateau State, including primary healthcare centres, general and teaching hospitals, accredited pharmacies, laboratories, and dental clinics. Tell me your LGA or community — for example Jos North, Jos South, Mangu, Pankshin, or Shendam — and whether you need a hospital, pharmacy, or lab, and I will read out the nearest ones.`,
      totalCount: facilities.length,
      lgaLabel: null,
      categoryLabel: null,
      facilities: [],
      others: [],
    };
  }

  const kind = serviceFilter ? `${serviceFilter.label} facilities` : hospitalsOnly ? 'accredited hospitals and clinics' : 'accredited facilities';
  const where = community && inCommunity.length === 0 ? ` in ${loc.lgas[0]}` : lgaLabel ? ` in ${lgaLabel}` : ' across Plateau State';
  const count =
    filtered.length === 1
      ? `PLASCHEMA has 1 accredited ${serviceFilter ? serviceFilter.label : hospitalsOnly ? 'hospital or clinic' : 'facility'}${where}`
      : `PLASCHEMA has ${filtered.length} ${kind}${where}`;
  const noneInCommunity = community && inCommunity.length === 0 ? `None is listed in ${community} itself. ` : '';
  const rest = elsewhere.length > 0 ? ` Another ${elsewhere.length} ${elsewhere.length === 1 ? 'is' : 'are'} elsewhere in ${loc.lgas[0]}.` : '';

  const long = filtered.length > ALL_AT_ONCE;
  if (loc.lgas.length > 1 && !loc.ambiguousJos) return inEachPlace(loc.lgas, filtered, count, serviceFilter);
  const said = long ? filtered.slice(0, MAIN_ONES) : filtered;
  const list =
    filtered.length <= WITH_DETAILS
      ? said.map((f) => formatFacilityForSpeech(f, serviceFilter?.serviceRe ?? null)).join('. ')
      : said.map(shortForm).join('. ');
  const narrow = !long
    ? ''
    : lgaLabel
      ? ` Which part of ${loc.ambiguousJos ? 'Jos' : (community ?? lgaLabel)} is nearest to you?`
      : ' Which area are you in, so I can give you the ones near you?';

  return {
    matched: true,
    speak: `${noneInCommunity}${count}${long ? `. ${said.length} of them are` : ''}: ${list}.${rest}${narrow}`,
    totalCount: filtered.length,
    lgaLabel,
    categoryLabel: serviceFilter?.label ?? null,
    facilities: said.map(publicFields),
    others: [...filtered.slice(said.length), ...elsewhere].map(shortForm),
  };
}
