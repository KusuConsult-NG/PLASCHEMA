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
  'rantya': 'Jos North',

  // Jos South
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
