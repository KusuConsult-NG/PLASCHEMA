/**
 * Does a caller match an enrollee record PLASCHEMA lodged? Used to settle a
 * lost or damaged ID card on the call (owner, 12 Dec 2026) instead of sending
 * the caller to an office.
 *
 * The caller states their details and they are compared here, on the server:
 * nothing from the record is read out to them, and a mismatch never says which
 * detail was wrong, so the line cannot be used to learn someone else's record.
 *
 * Dates of birth are kept as PLASCHEMA's exports wrote them
 * (scripts/import-plaschema-enrollees.js does not normalise them), so several
 * shapes are read, day before month as Nigerian records write them.
 */

export interface YMD {
  y: number;
  m: number;
  d: number;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function fullYear(y: number): number {
  if (y >= 100) return y;
  // Two-digit years in an enrollee register are births: never in the future.
  const now = new Date().getFullYear() % 100;
  return y <= now ? 2000 + y : 1900 + y;
}

function valid(y: number, m: number, d: number): YMD | null {
  if (!(y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? { y, m, d } : null;
}

/**
 * Every date the text could mean. "2026-03-04" and "4 March 1985" have one;
 * "04/03/1985" is read day first (4 March), and month first only when the day
 * cannot be a month ("03/24/1985").
 */
export function readDates(raw: string | null | undefined): YMD[] {
  const s = String(raw ?? '').trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1').replace(/,/g, ' ').replace(/\s+/g, ' ');
  if (!s) return [];
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (m) return [valid(+m[1], +m[2], +m[3])].filter(Boolean) as YMD[];
  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})$/.exec(s);
  if (m) {
    const a = +m[1], b = +m[2], y = fullYear(+m[3]);
    const dayFirst = valid(y, b, a);
    if (dayFirst) return [dayFirst];
    const monthFirst = valid(y, a, b);
    return monthFirst ? [monthFirst] : [];
  }
  m = /^(\d{1,2})[- ]([a-z]{3,9})[- ](\d{2,4})$/.exec(s);
  if (m && MONTHS[m[2].slice(0, 3)]) return [valid(fullYear(+m[3]), MONTHS[m[2].slice(0, 3)], +m[1])].filter(Boolean) as YMD[];
  m = /^([a-z]{3,9})[- ](\d{1,2})[- ](\d{2,4})$/.exec(s);
  if (m && MONTHS[m[1].slice(0, 3)]) return [valid(fullYear(+m[3]), MONTHS[m[1].slice(0, 3)], +m[2])].filter(Boolean) as YMD[];
  return [];
}

/**
 * A birth year in the future on record is read 100 years earlier as well: the
 * Formal export (12 Dec 2026) holds 1,432 dates in 2063-2068, spread over 337
 * days of the year, which are births in 1963-1968 written with the wrong
 * century. A caller who says "1965" matches "2065-04-04" on record.
 */
function withCenturyFix(dates: YMD[]): YMD[] {
  const now = new Date().getUTCFullYear();
  return dates.flatMap((d) => (d.y > now ? [d, { ...d, y: d.y - 100 }] : [d]));
}

export function sameDate(said: string | null | undefined, onRecord: string | null | undefined): boolean {
  const a = readDates(said);
  const b = withCenturyFix(readDates(onRecord));
  return a.some((x) => b.some((y) => x.y === y.y && x.m === y.m && x.d === y.d));
}

function nameWords(name: string | null | undefined): string[] {
  return String(name ?? '')
    .toLowerCase()
    .replace(/\b(mr|mrs|miss|ms|dr|prof|pharm|hon|barr|engr|alhaji|hajiya|chief|rev|pastor)\b\.?/g, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/**
 * The name the caller gave and the name on record share at least two words,
 * in any order ("Sunday Joy" for "JOY SUNDAY OKON"), or are the same single
 * word. Phone recognition of names is imperfect; the date of birth and the
 * identifier carry the rest of the check.
 */
export function sameName(said: string | null | undefined, onRecord: string | null | undefined): boolean {
  const a = new Set(nameWords(said));
  const b = nameWords(onRecord);
  if (!a.size || !b.length) return false;
  const shared = b.filter((w) => a.has(w)).length;
  return shared >= 2 || (a.size === 1 && b.length === 1 && shared === 1);
}

/** The local form of a Nigerian number, as the importer stores it ("08031234567"). */
export function localPhone(raw: string | null | undefined): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '');
  const local = digits.length === 13 && digits.startsWith('234') ? `0${digits.slice(3)}` : digits.length === 10 && /^[789]/.test(digits) ? `0${digits}` : digits;
  return local.length === 11 && local.startsWith('0') ? local : null;
}

/**
 * The ways an enrolment number said on a call may be written in the register.
 * Speech recognition gives "PLASCHEMA 2026 00100421" or "PLASCHEMA slash 2026
 * slash 00100421" for "PLASCHEMA/2026/00100421".
 */
export function enrolmentIdForms(said: string): string[] {
  const s = said.trim().replace(/\s*\b(?:slash|stroke)\b\s*/gi, '/').replace(/\s*([/-])\s*/g, '$1');
  const parts = s.split(/[\s/-]+/).filter(Boolean);
  return [...new Set([said.trim(), s, parts.join('/'), parts.join('-'), parts.join(' '), parts.join('')])].filter(Boolean);
}
