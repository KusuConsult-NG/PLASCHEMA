/**
 * Plateau State Location & Community Resolver for PLASCHEMA.
 *
 * Maps the 17 Local Government Areas (LGAs), major communities, wards, and
 * common ambiguous names cleanly so facility lookups resolve deterministically
 * in < 1 ms without hitting vector search.
 */

export const PLATEAU_CANONICAL_LGAS: readonly string[] = [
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

export interface ResolvedCommunityLocation {
  community: string;
  /** NIPOST postal code, or null where NIPOST's list does not place the community. */
  postalCode: string | null;
  ward: string;
  lga: string;
}

/**
 * Plateau State community → NIPOST postal code, ward and LGA.
 * Callers only state their community (never asked for postal code, ward, or LGA);
 * update-caller-profile resolves the postal code, ward, and LGA automatically.
 *
 * Postal codes are NIPOST's six-digit codes as published per LGA (zipcode.com.ng,
 * cross-checked with legit.ng, 11 Dec 2026):
 *   - a place NIPOST lists by name takes that code: Jos town neighbourhoods take
 *     their urban 9302xx code (Tudun Wada 930271, Rayfield 930252), villages their
 *     district code (Vom 930103 in Vwang district);
 *   - a place not listed takes its ward's code only where the ward is itself a
 *     NIPOST district (Rantya, Gyel B → Gyel district 930104);
 *   - otherwise null: no code is guessed.
 * Bukuru is 930281 on zipcode.com.ng and 930254 on legit.ng; the first is used.
 * The postal code is stored, never spoken; the ward and LGA are saved, never read back.
 *
 * Wards are INEC's registration areas (the CVR polling-unit locator,
 * cvr.inecnigeria.org/pu, 11 Dec 2026). A community sits in the ward where INEC
 * lists its polling units (Dadin Kowa, Anglo Jos → Zawan B; Hwolshe → Giring).
 * A place whose polling units are spread over wards with no clear majority
 * (Wase, Shendam, Bauchi Road, Fan) is left out: the caller is asked rather
 * than given a guessed ward, and a town that names its LGA is then taken as
 * that LGA.
 */
export const COMMUNITY_POSTAL_MAP: Readonly<Record<string, ResolvedCommunityLocation>> = {
  // Jos South (930101–930103)
  'rantya': { community: 'Rantya', postalCode: '930104', ward: 'Gyel B', lga: 'Jos South' },
  'state lowcost': { community: 'State Lowcost', postalCode: '930104', ward: 'Gyel B', lga: 'Jos South' },
  'rantya state lowcost': { community: 'Rantya, State Lowcost', postalCode: '930104', ward: 'Gyel B', lga: 'Jos South' },
  'gyel': { community: 'Gyel', postalCode: '930104', ward: 'Gyel A', lga: 'Jos South' },
  'gyel a': { community: 'Gyel A', postalCode: '930104', ward: 'Gyel A', lga: 'Jos South' },
  'gyel b': { community: 'Gyel B', postalCode: '930104', ward: 'Gyel B', lga: 'Jos South' },
  'bukuru': { community: 'Bukuru', postalCode: '930281', ward: 'Bukuru', lga: 'Jos South' },
  'rayfield': { community: 'Rayfield', postalCode: '930252', ward: 'Du', lga: 'Jos South' },
  'du': { community: 'Du', postalCode: '930101', ward: 'Du', lga: 'Jos South' },
  'dadin kowa': { community: 'Dadin Kowa', postalCode: '930272', ward: 'Zawan B', lga: 'Jos South' },
  'dadín kowa': { community: 'Dadin Kowa', postalCode: '930272', ward: 'Zawan B', lga: 'Jos South' },
  'zarmaganda': { community: 'Zarmaganda', postalCode: null, ward: 'Zawan B', lga: 'Jos South' },
  'hwolshe': { community: 'Hwolshe', postalCode: '930271', ward: 'Giring', lga: 'Jos South' },
  'anglo jos': { community: 'Anglo Jos', postalCode: '930253', ward: 'Zawan B', lga: 'Jos South' },
  'zawan': { community: 'Zawan', postalCode: '930101', ward: 'Zawan A', lga: 'Jos South' },
  'vom': { community: 'Vom', postalCode: '930103', ward: 'Turu', lga: 'Jos South' },
  'vwang': { community: 'Vwang', postalCode: '930103', ward: 'Vwang', lga: 'Jos South' },
  'kuru': { community: 'Kuru', postalCode: '930102', ward: 'Kuru A', lga: 'Jos South' },
  'shen': { community: 'Shen', postalCode: '930101', ward: 'Shen', lga: 'Jos South' },
  'turu': { community: 'Turu', postalCode: '930103', ward: 'Turu', lga: 'Jos South' },

  // Jos North (930105, 930251–930283)
  'tudun wada': { community: 'Tudun Wada', postalCode: '930271', ward: 'Tudun Wada / Kabong', lga: 'Jos North' },
  'kabong': { community: 'Kabong', postalCode: '930281', ward: 'Tudun Wada / Kabong', lga: 'Jos North' },
  'gada biyu': { community: 'Gada Biyu', postalCode: null, ward: 'Tudun Wada / Kabong', lga: 'Jos North' },
  'farin gada': { community: 'Farin Gada', postalCode: '930212', ward: 'Naraguta B', lga: 'Jos North' },
  'angwan rogo': { community: 'Angwan Rogo', postalCode: '930222', ward: 'Naraguta B', lga: 'Jos North' },
  'angwan rukuba': { community: 'Angwan Rukuba', postalCode: null, ward: 'Naraguta B', lga: 'Jos North' },
  'rock haven': { community: 'Rock Haven', postalCode: null, ward: 'Tudun Wada / Kabong', lga: 'Jos North' },
  'rockhaven': { community: 'Rock Haven', postalCode: null, ward: 'Tudun Wada / Kabong', lga: 'Jos North' },
  'terminus': { community: 'Terminus', postalCode: null, ward: 'Gangare', lga: 'Jos North' },
  'gangare': { community: 'Gangare', postalCode: '930241', ward: 'Gangare', lga: 'Jos North' },
  'dogon dutse': { community: 'Dogon Dutse', postalCode: null, ward: 'Naraguta B', lga: 'Jos North' },
  'nasarawa gwong': { community: 'Nasarawa Gwong', postalCode: '930105', ward: 'Naraguta A', lga: 'Jos North' },
  'gwong': { community: 'Gwong', postalCode: '930105', ward: 'Naraguta B', lga: 'Jos North' },
  'jenta': { community: 'Jenta', postalCode: '930213', ward: 'Jenta Adamu', lga: 'Jos North' },
  'jenta adam': { community: 'Jenta Adamu', postalCode: '930213', ward: 'Jenta Adamu', lga: 'Jos North' },
  'jenta mangoro': { community: 'Jenta Mangoro', postalCode: '930213', ward: 'Jenta Adamu', lga: 'Jos North' },
  'lamingo': { community: 'Lamingo', postalCode: null, ward: 'Jos Jarawa', lga: 'Jos North' },
  // No bare 'jos': it names three LGAs (Jos North, Jos South, Jos East), and as
  // a key it matched inside "Jos South" and "Jos East" and put those callers in
  // Jos North (11 Dec 2026).

  // Jos East (930108)
  'federe': { community: 'Federe', postalCode: '930110', ward: 'Federe', lga: 'Jos East' },
  'fobur': { community: 'Fobur', postalCode: '930106', ward: 'Fobur A', lga: 'Jos East' },
  'shere': { community: 'Shere', postalCode: '930108', ward: 'Shere East', lga: 'Jos East' },
  'angware': { community: 'Angware', postalCode: null, ward: 'Jarawan Kogi', lga: 'Jos East' },

  // Barkin Ladi (932106)
  'barkin ladi': { community: 'Barkin Ladi', postalCode: null, ward: 'Barkin Ladi', lga: 'Barkin Ladi' },
  'heipang': { community: 'Heipang', postalCode: '931103', ward: 'Heipang', lga: 'Barkin Ladi' },
  'foron': { community: 'Foron', postalCode: '931105', ward: 'Zabot', lga: 'Barkin Ladi' },
  'ropp': { community: 'Ropp', postalCode: null, ward: 'Marit/Mazat', lga: 'Barkin Ladi' },
  'gashish': { community: 'Gashish', postalCode: '931102', ward: 'Kurra Falls', lga: 'Barkin Ladi' },

  // Bassa (930113)
  'miango': { community: 'Miango', postalCode: '930113', ward: 'Tahu', lga: 'Bassa' },
  'rukuba': { community: 'Rukuba', postalCode: '930114', ward: 'Kishika', lga: 'Bassa' },
  'jebbu bassa': { community: 'Jebbu Bassa', postalCode: '930112', ward: 'Buhit', lga: 'Bassa' },
  'jengre': { community: 'Jengre', postalCode: '930119', ward: 'Jengre', lga: 'Bassa' },

  // Mangu (932101)
  'mangu': { community: 'Mangu', postalCode: '932101', ward: 'Mangu I', lga: 'Mangu' },
  'gindiri': { community: 'Gindiri', postalCode: '932103', ward: 'Gindiri I', lga: 'Mangu' },
  'panyam': { community: 'Panyam', postalCode: '932104', ward: 'Panyam', lga: 'Mangu' },
  'ampang west': { community: 'Ampang West', postalCode: null, ward: 'Ampang West', lga: 'Mangu' },
  'pushit': { community: 'Pushit', postalCode: '932106', ward: 'Pushit', lga: 'Mangu' },
  'kerang': { community: 'Kerang', postalCode: '932107', ward: 'Kerang', lga: 'Mangu' },

  // Pankshin (933101)
  'pankshin': { community: 'Pankshin', postalCode: '933101', ward: 'Pankshin Central', lga: 'Pankshin' },
  'wuseli': { community: 'Wuseli', postalCode: '933101', ward: 'Pankshin Chigwong', lga: 'Pankshin' },
  'chip': { community: 'Chip', postalCode: '933103', ward: 'Chip', lga: 'Pankshin' },
  'fior': { community: 'Fier', postalCode: '933105', ward: 'Fier', lga: 'Pankshin' },

  // Kanam (942104)
  'dengi': { community: 'Dengi', postalCode: '942101', ward: 'Dengi', lga: 'Kanam' },
  'kanam': { community: 'Kanam', postalCode: '942102', ward: 'Kanam', lga: 'Kanam' },
  'kantana': { community: 'Kantana', postalCode: '942104', ward: 'Kantana', lga: 'Kanam' },

  // Kanke (933104)
  'kanke': { community: 'Kanke', postalCode: null, ward: 'Kabwir Pada', lga: 'Kanke' },
  'kabwir': { community: 'Kabwir', postalCode: '933108', ward: 'Kabwir Pada', lga: 'Kanke' },
  'kwali': { community: 'Kwali', postalCode: null, ward: 'Kabwir Pada', lga: 'Kanke' },
  'ampang east': { community: 'Ampang East', postalCode: '933109', ward: 'Ampang East', lga: 'Kanke' },

  // Bokkos (932104)
  'bokkos': { community: 'Bokkos', postalCode: '932112', ward: 'Bokkos', lga: 'Bokkos' },
  'mushere': { community: 'Mushere', postalCode: '932113', ward: 'Mushere Central', lga: 'Bokkos' },
  'daffo': { community: 'Daffo', postalCode: '932110', ward: 'Daffo', lga: 'Bokkos' },
  'richa': { community: 'Richa', postalCode: '932109', ward: 'Richa', lga: 'Bokkos' },

  // Riyom (931101)
  'riyom': { community: 'Riyom', postalCode: '931107', ward: 'Riyom', lga: 'Riyom' },
  'hoss': { community: 'Hoss', postalCode: '931107', ward: 'Ra-Hoss', lga: 'Riyom' },
  'bachit': { community: 'Bachit', postalCode: null, ward: 'Sharubutu', lga: 'Riyom' },
  'ganawuri': { community: 'Ganawuri', postalCode: null, ward: 'Danto', lga: 'Riyom' },

  // Mikang (940105)
  'mikang': { community: 'Mikang', postalCode: null, ward: 'Tunkus', lga: 'Mikang' },
  'tunkus': { community: 'Tunkus', postalCode: '940107', ward: 'Tunkus', lga: 'Mikang' },

  // Qua'an Pan (940106)
  'baap': { community: 'Baap', postalCode: null, ward: 'Bwall', lga: "Qua'an Pan" },
  'namu': { community: 'Namu', postalCode: '940116', ward: 'Namu', lga: "Qua'an Pan" },
  'kwalla': { community: 'Kwalla', postalCode: '940111', ward: 'Kwalla Moeda', lga: "Qua'an Pan" },
  'doemak': { community: 'Doemak', postalCode: '940109', ward: 'Doemak-Koplong', lga: "Qua'an Pan" },

  // Shendam (940101)
  'yelwa': { community: 'Yelwa', postalCode: '940101', ward: 'Yelwa', lga: 'Shendam' },
  'kalong': { community: 'Kalong', postalCode: null, ward: 'Kalong', lga: 'Shendam' },

  // Langtang North & South (941101, 941105)
  'mabudi': { community: 'Mabudi', postalCode: '941109', ward: 'Mabudi', lga: 'Langtang South' },

  // Wase (942101)
  'bashar': { community: 'Bashar', postalCode: '942108', ward: 'Bashar', lga: 'Wase' },
};

function normalizePlace(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Each LGA as it appears in normalised words ("Qua'an Pan" → "quaan pan"), longest first. */
const LGA_WORDS: ReadonlyArray<{ key: string; lga: string }> = PLATEAU_CANONICAL_LGAS.map((lga) => ({
  key: normalizePlace(lga),
  lga,
})).sort((a, b) => b.key.length - a.key.length);

function wordRe(key: string): RegExp {
  return new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
}

/**
 * The LGAs named in what the caller said, and the words left once they are
 * taken out ("Bukuru, Jos South" → Jos South, "bukuru"). Whole words only, so
 * "Jos" alone names no LGA.
 */
export function splitLgaFromPlace(input: string): { lgas: string[]; rest: string } {
  let rest = normalizePlace(input);
  const lgas: string[] = [];
  for (const { key, lga } of LGA_WORDS) {
    const re = wordRe(key);
    if (re.test(rest)) {
      lgas.push(lga);
      rest = rest.replace(new RegExp(re.source, 'g'), ' ').replace(/\s+/g, ' ').trim();
    }
  }
  return { lgas, rest };
}

/**
 * The one LGA a caller's place words name when they name an LGA and nothing
 * else ("Jos South", "I'm in Jos East LGA"), or null. Lets update-caller-profile
 * treat "Jos South" given as a community as the LGA it is.
 */
export function lgaOnlyPlace(input: string): string | null {
  const { lgas, rest } = splitLgaFromPlace(input);
  if (lgas.length !== 1) return null;
  const leftover = rest.replace(/\b(i|im|am|in|at|from|live|living|the|of|lga|local|government|area|plateau|state)\b/g, ' ').trim();
  return leftover ? null : lgas[0];
}

/**
 * Resolve a Plateau State community name to its postal code, ward, and LGA.
 *
 * An LGA named in the same words is taken out before matching, and a community
 * whose LGA is not the one the caller named is no match: "Hwolshe, Jos North"
 * returns null (the caller is asked) rather than a Jos South ward. A town that
 * shares its LGA's name ("Mangu", "Bassa") still matches as a whole phrase.
 * Exact normalised names first, then the longest community contained in the
 * phrase.
 */
export function resolveCommunityToLocation(input: string): ResolvedCommunityLocation | null {
  const norm = normalizePlace(input);
  if (!norm) return null;
  if (COMMUNITY_POSTAL_MAP[norm]) return COMMUNITY_POSTAL_MAP[norm];
  const { lgas, rest } = splitLgaFromPlace(norm);
  if (lgas.length > 1) return null;
  const fits = (loc: ResolvedCommunityLocation) => lgas.length === 0 || loc.lga === lgas[0];
  if (!rest) return null;
  if (COMMUNITY_POSTAL_MAP[rest]) return fits(COMMUNITY_POSTAL_MAP[rest]) ? COMMUNITY_POSTAL_MAP[rest] : null;
  // Match longest known community name contained in the caller's phrase
  let best: ResolvedCommunityLocation | null = null;
  let bestLen = 0;
  for (const [key, loc] of Object.entries(COMMUNITY_POSTAL_MAP)) {
    if (key.length > bestLen && wordRe(key).test(rest)) {
      best = loc;
      bestLen = key.length;
    }
  }
  return best && fits(best) ? best : null;
}

/** Well-known Plateau State communities/wards mapped to their canonical LGA. */
const COMMUNITY_TO_LGA: Readonly<Record<string, string>> = {
  // Jos North
  'tudun wada': 'Jos North',
  'kabong': 'Jos North',
  'gada biyu': 'Jos North',
  'farin gada': 'Jos North',
  'terminus': 'Jos North',
  'angwan rukuba': 'Jos North',
  'angwan rogo': 'Jos North',
  'dogon dutse': 'Jos North',
  'nasarawa gwong': 'Jos North',
  'gwong': 'Jos North',
  'jenta': 'Jos North',
  'rock haven': 'Jos North',
  'bauchi road': 'Jos North',
  'lamingo': 'Jos North',

  // Jos South
  'rantya': 'Jos South',
  'bukuru': 'Jos South',
  'rayfield': 'Jos South',
  'gyel': 'Jos South',
  'zawan': 'Jos South',
  'vom': 'Jos South',
  'kuru': 'Jos South',
  'du': 'Jos South',
  'dadín kowa': 'Jos South',
  'dadin kowa': 'Jos South',
  'zarmaganda': 'Jos South',
  'hwolshe': 'Jos South',
  'anglo jos': 'Jos South',
  'state lowcost': 'Jos South',
  'mararaba jama': 'Jos South',
  'vwang': 'Jos South',

  // Jos East
  'federe': 'Jos East',
  'fobur': 'Jos East',
  'shere': 'Jos East',

  // Barkin Ladi
  'heipang': 'Barkin Ladi',
  'foron': 'Barkin Ladi',
  'ropp': 'Barkin Ladi',
  'fan': 'Barkin Ladi',
  'gashish': 'Barkin Ladi',

  // Bassa
  'miango': 'Bassa',
  'rukuba': 'Bassa',
  'jebbu bassa': 'Bassa',
  'jengre': 'Bassa',

  // Mangu
  'gindiri': 'Mangu',
  'panyam': 'Mangu',
  'ampang west': 'Mangu',
  'pushit': 'Mangu',
  'kerang': 'Mangu',

  // Pankshin
  'wuseli': 'Pankshin',
  'chip': 'Pankshin',
  'fior': 'Pankshin',

  // Kanam
  'dengi': 'Kanam',
  'kantana': 'Kanam',

  // Kanke
  'kabwir': 'Kanke',
  'kwali': 'Kanke',
  'ampang east': 'Kanke',

  // Bokkos
  'mushere': 'Bokkos',
  'daffo': 'Bokkos',
  'richa': 'Bokkos',

  // Riyom
  'hoss': 'Riyom',
  'bachit': 'Riyom',
  'ganawuri': 'Riyom',

  // Mikang
  'tunkus': 'Mikang',
  'piapung': 'Mikang',

  // Qua'an Pan
  'baap': "Qua'an Pan",
  'namu': "Qua'an Pan",
  'doemak': "Qua'an Pan",
  'kwalla': "Qua'an Pan",

  // Shendam
  'yelwa': 'Shendam',
  'kalong': 'Shendam',

  // Langtang South
  'mabudi': 'Langtang South',

  // Wase
  'bashar': 'Wase',
  'zurak': 'Wase',
};

export interface ResolvedLocation {
  /** Matched canonical LGA(s). Ambiguous "Jos" resolves to Jos North + Jos South; "Langtang" resolves to both Langtangs. */
  lgas: string[];
  /** Specific community/ward matched, if any. */
  community: string | null;
  /** True when the caller said "Jos" without specifying North/South/East. */
  ambiguousJos: boolean;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function resolvePlateauLocation(query: string): ResolvedLocation {
  const q = String(query ?? '')
    .toLowerCase()
    .replace(/’/g, "'")
    // "Langtang North and South", "Jos North or East": both named, the second without its first word.
    .replace(/\b(jos|langtang) (north|south|east)((?:\s*,\s*|\s+(?:and|or)\s+)(?:north|south|east)\b)+/g, (all, town) => all.replace(/\b(north|south|east)\b/g, `${town} $1`).replace(`${town} ${town}`, town));
  if (!q.trim()) return { lgas: [], community: null, ambiguousJos: false };

  // 1. Every LGA named, and the LGA of every community named besides, in the order they were said. Only the
  // longest-named LGA was taken: "Bokkos first, then Qua'an Pan and Langtang South" was answered for one of the
  // three (practice caller, 24 Dec 2026).
  let rest = q;
  const at = new Map<string, number>();
  const take = (words: string, lga: string): boolean => {
    const m = new RegExp(`\\b${escapeRe(words)}\\b`).exec(rest);
    if (!m) return false;
    at.set(lga, Math.min(at.get(lga) ?? Infinity, m.index));
    rest = rest.replace(new RegExp(`\\b${escapeRe(words)}\\b`, 'g'), (w) => ' '.repeat(w.length));
    return true;
  };
  for (const lga of [...PLATEAU_CANONICAL_LGAS].sort((a, b) => b.length - a.length)) take(lga.toLowerCase(), lga);
  const lgaNamed = at.size > 0;
  // Short community names are also words ("fan", "du", "chip"): alone they are looked at below, never added to others.
  for (const comm of Object.keys(COMMUNITY_TO_LGA).filter((c) => c.length > 4).sort((a, b) => b.length - a.length)) take(comm, COMMUNITY_TO_LGA[comm]);
  if (lgaNamed || at.size > 1) {
    return { lgas: [...at].sort((a, b) => a[1] - b[1]).map(([lga]) => lga), community: null, ambiguousJos: false };
  }

  // 2. Community / ward match (longest first)
  const communities = Object.keys(COMMUNITY_TO_LGA).sort((a, b) => b.length - a.length);
  for (const comm of communities) {
    if (new RegExp(`\\b${escapeRe(comm)}\\b`, 'i').test(q)) {
      return {
        lgas: [COMMUNITY_TO_LGA[comm]],
        community: comm.replace(/\b\w/g, (c) => c.toUpperCase()),
        ambiguousJos: false,
      };
    }
  }

  // 3. Ambiguous "Langtang" -> both Langtang North and Langtang South
  if (/\blangtang\b/i.test(q)) {
    return { lgas: ['Langtang North', 'Langtang South'], community: null, ambiguousJos: false };
  }

  // 4. Ambiguous "Jos" -> Jos North and Jos South (with flag)
  if (/\bjos\b/i.test(q)) {
    return { lgas: ['Jos North', 'Jos South'], community: null, ambiguousJos: true };
  }

  return { lgas: [], community: null, ambiguousJos: false };
}

/** Every community in the sentence, as said (short names, which are also words, left out). */
export function communitiesNamed(query: string): string[] {
  const q = String(query ?? '').toLowerCase().replace(/’/g, "'");
  return Object.keys(COMMUNITY_TO_LGA).filter((c) => c.length > 4 && new RegExp(`\\b${escapeRe(c)}\\b`).test(q));
}

/** Whether these words are a community, ward or LGA on PLASCHEMA's map: how a place is known when recognition writes no capitals (Hausa). */
export function isKnownPlace(words: string): boolean {
  return resolveCommunityToLocation(words) !== null || resolvePlateauLocation(words).lgas.length === 1;
}

/** Whether two answers name the same place, whatever small words are around it ("Bukuru", "Bukuru community"). */
export function samePlace(a: string, b: string): boolean {
  const bare = (s: string) =>
    normalizePlace(s).replace(/\b(local government area|local government|lga|ward|community|village|town|area|plateau state|plateau|state)\b/g, ' ').replace(/\s+/g, ' ').trim();
  return bare(a) === bare(b);
}
