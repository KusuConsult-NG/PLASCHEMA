/**
 * Phonetic / Phone-ASR Normalization Layer for PLASCHEMA Helpline.
 *
 * Normalizes recurring 8 kHz phone-line mishearings BEFORE fast-path lookup or
 * vector RAG search, without bloating the STT keyterm boost list (which causes
 * false insertions on Deepgram Nova-3 — see plateau-vocabulary.ts).
 */

const PHONETIC_RULES: ReadonlyArray<[RegExp, string]> = [
  // Agency & scheme acronyms
  [/\b(?:plus\s*schema|play\s*schema|pla\s*schema|plaskema|plastima|plashema|plasma\s*(?:health|scheme|insurance|card|helpline))\b/gi, 'PLASCHEMA'],
  [/\b(?:song\s*guy|song\s*eye|song\s*hai|songai)\b/gi, 'SONGHAI'],
  [/\b(?:b\s*h\s*c\s*p\s*f|b\s*h\s*c\s*p|bhcp)\b/gi, 'BHCPF'],
  [/\b(?:t\s*ship|tee\s*ship|t-ship|ti\s*ship|t\s*i\s*s\s*h\s*i\s*p)\b/gi, 'TISHIP'],
  [/\b(?:n\s*h\s*i\s*a|n\s*h\s*i\s*s)\b/gi, 'NHIA'],
  [/\b(?:h\s*m\s*o)\b/gi, 'HMO'],
  [/\b(?:p\s*h\s*c\s*p?)\b/gi, 'PHC'],

  // Plateau State LGAs commonly misheard over 8 kHz telephony
  [/\b(?:jos\s*not|jos\s*note|just\s*north|joss\s*north|jos-north)\b/gi, 'Jos North'],
  [/\b(?:jos\s*out|just\s*south|joss\s*south|jos-south)\b/gi, 'Jos South'],
  [/\b(?:jos\s*is|just\s*east|joss\s*east|jos-east)\b/gi, 'Jos East'],
  [/\b(?:barking\s*lady|barakin\s*ladi|barkin\s*lady|b\/?ladi)\b/gi, 'Barkin Ladi'],
  [/\b(?:pan\s*chin|pank\s*chin|pangshin|panksin|punk\s*shin)\b/gi, 'Pankshin'],
  [/\b(?:quaan\s*pan|qua\s*an\s*pan|kwan\s*pan|quan\s*pan|quaan-pan)\b/gi, "Qua'an Pan"],
  [/\b(?:lang\s*tang\s*north|lantang\s*north)\b/gi, 'Langtang North'],
  [/\b(?:lang\s*tang\s*south|lantang\s*south)\b/gi, 'Langtang South'],
  [/\b(?:lang\s*tang|lantang)\b/gi, 'Langtang'],
  [/\b(?:bokos|boko\s*lga|bockos)\b/gi, 'Bokkos'],
  [/\b(?:shen\s*dam|she\s*dam|shendan)\b/gi, 'Shendam'],
  [/\b(?:reom|riyom\s*lga)\b/gi, 'Riyom'],
  [/\b(?:car\s*nam|kanan)\b/gi, 'Kanam'],
  [/\b(?:can\s*ke|kanki)\b/gi, 'Kanke'],
  [/\b(?:me\s*kang|mikang\s*lga)\b/gi, 'Mikang'],
  [/\b(?:wa\s*say|wassi)\b/gi, 'Wase'],
  [/\b(?:basa|bassa\s*lga)\b/gi, 'Bassa'],
  // "mango" is a real fruit word — only normalize in location/health context
  [/\b(?:in|at|near|around|from)\s+mango\b/gi, 'in Mangu'],
  [/\bmango\s+(?:lga|hospital|clinic|pharmacy|facility|facilities|centre|center)\b/gi, 'Mangu hospital'],

  // Major Plateau communities / wards
  [/\b(?:book\s*roo|bukru|bukuru\s*town)\b/gi, 'Bukuru'],
  [/\b(?:ray\s*field)\b/gi, 'Rayfield'],
  [/\b(?:rant\s*ya|rantia)\b/gi, 'Rantya'],
  [/\b(?:high\s*pang|haipang)\b/gi, 'Heipang'],
  [/\b(?:car\s*bong)\b/gi, 'Kabong'],
  [/\b(?:too\s*dun\s*wada|tudun\s*water)\b/gi, 'Tudun Wada'],
  [/\b(?:farin\s*garter|faringada)\b/gi, 'Farin Gada'],
  [/\b(?:garter\s*biyu|gadabiyu)\b/gi, 'Gada Biyu'],
  [/\b(?:zarma\s*ganda)\b/gi, 'Zarmaganda'],

  // Healthcare service synonyms
  [/\b(?:drug\s*store|drugstore|chemist|chemists)\b/gi, 'pharmacy'],
  [/\b(?:lab\s*test|blood\s*test|diagnostic\s*centre|diagnostic\s*center)\b/gi, 'laboratory'],
  [/\b(?:eye\s*doctor|eye\s*clinic|eye\s*hospital)\b/gi, 'ophthalmology'],
  [/\b(?:tooth\s*clinic|teeth\s*clinic|dentist)\b/gi, 'dental'],
];

/**
 * Normalize phone-ASR mishearings in a caller's query before fast-path or RAG search.
 * Pure, deterministic, < 1 ms.
 */
export function normalizePlaschemaAsrQuery(raw: string): string {
  let out = String(raw ?? '').trim();
  if (!out) return '';
  for (const [pattern, replacement] of PHONETIC_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s+/g, ' ').trim();
}
