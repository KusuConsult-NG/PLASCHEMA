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
  postalCode: string;
  ward: string;
  lga: string;
}

/**
 * Plateau State community → official NIPOST postal code → ward + LGA mapping.
 * Callers only state their community (never asked for postal code, ward, or LGA);
 * update-caller-profile resolves the postal code, ward, and LGA automatically.
 */
const COMMUNITY_POSTAL_MAP: Readonly<Record<string, ResolvedCommunityLocation>> = {
  // Jos South (930101–930103)
  'rantya': { community: 'Rantya', postalCode: '930103', ward: 'Gyel B', lga: 'Jos South' },
  'state lowcost': { community: 'State Lowcost', postalCode: '930103', ward: 'Gyel B', lga: 'Jos South' },
  'rantya state lowcost': { community: 'Rantya, State Lowcost', postalCode: '930103', ward: 'Gyel B', lga: 'Jos South' },
  'gyel': { community: 'Gyel', postalCode: '930101', ward: 'Gyel A', lga: 'Jos South' },
  'gyel a': { community: 'Gyel A', postalCode: '930101', ward: 'Gyel A', lga: 'Jos South' },
  'gyel b': { community: 'Gyel B', postalCode: '930103', ward: 'Gyel B', lga: 'Jos South' },
  'bukuru': { community: 'Bukuru', postalCode: '930101', ward: 'Bukuru', lga: 'Jos South' },
  'rayfield': { community: 'Rayfield', postalCode: '930103', ward: 'Du', lga: 'Jos South' },
  'du': { community: 'Du', postalCode: '930103', ward: 'Du', lga: 'Jos South' },
  'dadin kowa': { community: 'Dadin Kowa', postalCode: '930103', ward: 'Gyel A', lga: 'Jos South' },
  'dadín kowa': { community: 'Dadin Kowa', postalCode: '930103', ward: 'Gyel A', lga: 'Jos South' },
  'zarmaganda': { community: 'Zarmaganda', postalCode: '930103', ward: 'Gyel B', lga: 'Jos South' },
  'hwolshe': { community: 'Hwolshe', postalCode: '930103', ward: 'Gyel A', lga: 'Jos South' },
  'anglo jos': { community: 'Anglo Jos', postalCode: '930103', ward: 'Gyel A', lga: 'Jos South' },
  'zawan': { community: 'Zawan', postalCode: '930101', ward: 'Zawan', lga: 'Jos South' },
  'vom': { community: 'Vom', postalCode: '930102', ward: 'Vwang', lga: 'Jos South' },
  'vwang': { community: 'Vwang', postalCode: '930102', ward: 'Vwang', lga: 'Jos South' },
  'kuru': { community: 'Kuru', postalCode: '930102', ward: 'Kuru', lga: 'Jos South' },
  'mararaba jama': { community: "Mararaba Jama'a", postalCode: '930102', ward: 'Kuru', lga: 'Jos South' },
  'shen': { community: 'Shen', postalCode: '930103', ward: 'Shen', lga: 'Jos South' },
  'turu': { community: 'Turu', postalCode: '930102', ward: 'Turu', lga: 'Jos South' },

  // Jos North (930105, 930251–930283)
  'tudun wada': { community: 'Tudun Wada', postalCode: '930105', ward: 'Tudun Wada / Kabong', lga: 'Jos North' },
  'kabong': { community: 'Kabong', postalCode: '930105', ward: 'Tudun Wada / Kabong', lga: 'Jos North' },
  'gada biyu': { community: 'Gada Biyu', postalCode: '930105', ward: 'Tudun Wada / Kabong', lga: 'Jos North' },
  'farin gada': { community: 'Farin Gada', postalCode: '930105', ward: 'Naraguta B', lga: 'Jos North' },
  'angwan rogo': { community: 'Angwan Rogo', postalCode: '930105', ward: 'Naraguta B', lga: 'Jos North' },
  'angwan rukuba': { community: 'Angwan Rukuba', postalCode: '930105', ward: 'Naraguta B', lga: 'Jos North' },
  'rock haven': { community: 'Rock Haven', postalCode: '930105', ward: 'Tudun Wada / Kabong', lga: 'Jos North' },
  'rockhaven': { community: 'Rock Haven', postalCode: '930105', ward: 'Tudun Wada / Kabong', lga: 'Jos North' },
  'terminus': { community: 'Terminus', postalCode: '930253', ward: 'Gangare', lga: 'Jos North' },
  'gangare': { community: 'Gangare', postalCode: '930253', ward: 'Gangare', lga: 'Jos North' },
  'dogon dutse': { community: 'Dogon Dutse', postalCode: '930105', ward: 'Naraguta B', lga: 'Jos North' },
  'nasarawa gwong': { community: 'Nasarawa Gwong', postalCode: '930105', ward: 'Naraguta A', lga: 'Jos North' },
  'gwong': { community: 'Gwong', postalCode: '930105', ward: 'Naraguta A', lga: 'Jos North' },
  'jenta': { community: 'Jenta', postalCode: '930251', ward: 'Jenta Adamu', lga: 'Jos North' },
  'jenta adam': { community: 'Jenta Adamu', postalCode: '930251', ward: 'Jenta Adamu', lga: 'Jos North' },
  'jenta mangoro': { community: 'Jenta Mangoro', postalCode: '930251', ward: 'Jenta Mangoro', lga: 'Jos North' },
  'bauchi road': { community: 'Bauchi Road', postalCode: '930105', ward: 'Naraguta B', lga: 'Jos North' },
  'lamingo': { community: 'Lamingo', postalCode: '930105', ward: 'Jos Jarawa', lga: 'Jos North' },
  // No bare 'jos': it names three LGAs (Jos North, Jos South, Jos East), and as
  // a key it matched inside "Jos South" and "Jos East" and put those callers in
  // Jos North (11 Dec 2026).

  // Jos East (930108)
  'federe': { community: 'Federe', postalCode: '930108', ward: 'Federe', lga: 'Jos East' },
  'fobur': { community: 'Fobur', postalCode: '930108', ward: 'Fobur', lga: 'Jos East' },
  'shere': { community: 'Shere', postalCode: '930108', ward: 'Shere East', lga: 'Jos East' },
  'angware': { community: 'Angware', postalCode: '930108', ward: 'Angware', lga: 'Jos East' },

  // Barkin Ladi (932106)
  'barkin ladi': { community: 'Barkin Ladi', postalCode: '932106', ward: 'Barkin Ladi', lga: 'Barkin Ladi' },
  'heipang': { community: 'Heipang', postalCode: '932106', ward: 'Heipang', lga: 'Barkin Ladi' },
  'foron': { community: 'Foron', postalCode: '932106', ward: 'Foron', lga: 'Barkin Ladi' },
  'ropp': { community: 'Ropp', postalCode: '932106', ward: 'Ropp', lga: 'Barkin Ladi' },
  'fan': { community: 'Fan', postalCode: '932106', ward: 'Fan', lga: 'Barkin Ladi' },
  'gashish': { community: 'Gashish', postalCode: '932106', ward: 'Gashish', lga: 'Barkin Ladi' },

  // Bassa (930113)
  'bassa': { community: 'Bassa', postalCode: '930113', ward: 'Bassa', lga: 'Bassa' },
  'miango': { community: 'Miango', postalCode: '930113', ward: 'Miango', lga: 'Bassa' },
  'rukuba': { community: 'Rukuba', postalCode: '930113', ward: 'Kishika', lga: 'Bassa' },
  'jebbu bassa': { community: 'Jebbu Bassa', postalCode: '930113', ward: 'Bassa', lga: 'Bassa' },
  'jengre': { community: 'Jengre', postalCode: '930114', ward: 'Jengre', lga: 'Bassa' },

  // Mangu (932101)
  'mangu': { community: 'Mangu', postalCode: '932101', ward: 'Mangu I', lga: 'Mangu' },
  'gindiri': { community: 'Gindiri', postalCode: '932102', ward: 'Gindiri I', lga: 'Mangu' },
  'panyam': { community: 'Panyam', postalCode: '932103', ward: 'Panyam', lga: 'Mangu' },
  'ampang west': { community: 'Ampang West', postalCode: '932101', ward: 'Ampang West', lga: 'Mangu' },
  'pushit': { community: 'Pushit', postalCode: '932101', ward: 'Pushit', lga: 'Mangu' },
  'kerang': { community: 'Kerang', postalCode: '932101', ward: 'Kerang', lga: 'Mangu' },

  // Pankshin (933101)
  'pankshin': { community: 'Pankshin', postalCode: '933101', ward: 'Pankshin Central', lga: 'Pankshin' },
  'wuseli': { community: 'Wuseli', postalCode: '933101', ward: 'Wuseli', lga: 'Pankshin' },
  'chip': { community: 'Chip', postalCode: '933102', ward: 'Chip', lga: 'Pankshin' },
  'fior': { community: 'Fier', postalCode: '933101', ward: 'Fier', lga: 'Pankshin' },

  // Kanam (942104)
  'dengi': { community: 'Dengi', postalCode: '942104', ward: 'Dengi', lga: 'Kanam' },
  'kanam': { community: 'Kanam', postalCode: '942104', ward: 'Kanam', lga: 'Kanam' },
  'kantana': { community: 'Kantana', postalCode: '942104', ward: 'Kantana', lga: 'Kanam' },

  // Kanke (933104)
  'kanke': { community: 'Kanke', postalCode: '933104', ward: 'Kwal', lga: 'Kanke' },
  'kabwir': { community: 'Kabwir', postalCode: '933104', ward: 'Kabwir Pada', lga: 'Kanke' },
  'kwali': { community: 'Kwali', postalCode: '933104', ward: 'Kwal', lga: 'Kanke' },
  'ampang east': { community: 'Ampang East', postalCode: '933104', ward: 'Ampang East', lga: 'Kanke' },

  // Bokkos (932104)
  'bokkos': { community: 'Bokkos', postalCode: '932104', ward: 'Bokkos', lga: 'Bokkos' },
  'mushere': { community: 'Mushere', postalCode: '932104', ward: 'Mushere', lga: 'Bokkos' },
  'daffo': { community: 'Daffo', postalCode: '932104', ward: 'Daffo', lga: 'Bokkos' },
  'richa': { community: 'Richa', postalCode: '932104', ward: 'Richa', lga: 'Bokkos' },

  // Riyom (931101)
  'riyom': { community: 'Riyom', postalCode: '931101', ward: 'Riyom', lga: 'Riyom' },
  'hoss': { community: 'Hoss', postalCode: '931101', ward: 'Riyom', lga: 'Riyom' },
  'bachit': { community: 'Bachit', postalCode: '931101', ward: 'Bachit', lga: 'Riyom' },
  'ganawuri': { community: 'Ganawuri', postalCode: '931101', ward: 'Bum', lga: 'Riyom' },

  // Mikang (940105)
  'mikang': { community: 'Mikang', postalCode: '940105', ward: 'Tunkus', lga: 'Mikang' },
  'tunkus': { community: 'Tunkus', postalCode: '940105', ward: 'Tunkus', lga: 'Mikang' },
  'piapung': { community: 'Piapung', postalCode: '940105', ward: 'Piapung', lga: 'Mikang' },

  // Qua'an Pan (940106)
  'baap': { community: 'Baap', postalCode: '940106', ward: 'Doemak', lga: "Qua'an Pan" },
  'namu': { community: 'Namu', postalCode: '940106', ward: 'Namu', lga: "Qua'an Pan" },
  'kwalla': { community: 'Kwalla', postalCode: '940106', ward: 'Kwalla', lga: "Qua'an Pan" },
  'doemak': { community: 'Doemak', postalCode: '940106', ward: 'Doemak', lga: "Qua'an Pan" },

  // Shendam (940101)
  'shendam': { community: 'Shendam', postalCode: '940101', ward: 'Shendam Central', lga: 'Shendam' },
  'yelwa': { community: 'Yelwa', postalCode: '940102', ward: 'Yelwa', lga: 'Shendam' },
  'kalong': { community: 'Kalong', postalCode: '940101', ward: 'Kalong', lga: 'Shendam' },

  // Langtang North & South (941101, 941105)
  'langtang': { community: 'Langtang', postalCode: '941101', ward: 'Langtang Central', lga: 'Langtang North' },
  'mabudi': { community: 'Mabudi', postalCode: '941105', ward: 'Mabudi', lga: 'Langtang South' },

  // Wase (942101)
  'wase': { community: 'Wase', postalCode: '942101', ward: 'Wase', lga: 'Wase' },
  'bashar': { community: 'Bashar', postalCode: '942102', ward: 'Bashar', lga: 'Wase' },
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
  const q = String(query ?? '').toLowerCase().replace(/’/g, "'");
  if (!q.trim()) return { lgas: [], community: null, ambiguousJos: false };

  // 1. Direct canonical LGA match (longest names first so "Jos North" beats "Jos")
  const sortedLgas = [...PLATEAU_CANONICAL_LGAS].sort((a, b) => b.length - a.length);
  for (const lga of sortedLgas) {
    if (new RegExp(`\\b${escapeRe(lga.toLowerCase())}\\b`, 'i').test(q)) {
      return { lgas: [lga], community: null, ambiguousJos: false };
    }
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
