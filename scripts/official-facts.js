/**
 * scripts/official-facts.js: npm run facts:check
 *
 * One official record for each fact PLASCHEMA callers are told
 * (data/plaschema-official-facts.json; the facilities in
 * data/plaschema-facilities.json), and every copy agrees with it.
 *
 * The copies are the knowledge documents, the FAQs and persona in
 * setup-plaschema.js, the line's quick answers, the portal, the payments page
 * and the WhatsApp closing. CI runs this (official-facts.spec.ts), so a change
 * where a copy disagrees with the record cannot be merged. What the live server
 * holds is compared by check-live-facts.js.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const KB = 'scripts/plaschema-knowledge-base';

function loadRecords() {
  return {
    facts: JSON.parse(read('data/plaschema-official-facts.json')),
  };
}

/** Code that states a fact to somebody. */
const CODE = [
  'apps/api/src/agent-tools/plaschema-facility-search.ts',
  'apps/api/src/agent-tools/plaschema-info-search.ts',
  'apps/api/src/helpline.ts',
  'apps/api/src/voice-local/conversation-check.ts',
  'apps/api/src/whatsapp/conversation-closing.service.ts',
  'apps/web/src/app/portal/page.tsx',
  'apps/web/src/app/payments/page.tsx',
];

/** Everything a caller can be answered from: [where, text]. */
function copies() {
  const { FAQS, PERSONA_PROMPT, WELCOME_MESSAGE } = require('./setup-plaschema');
  return [
    ...fs.readdirSync(path.join(ROOT, KB)).filter((f) => f.endsWith('.md')).sort().map((f) => [f, read(`${KB}/${f}`)]),
    ...FAQS.map((f) => [`FAQ "${f.q}"`, f.a]),
    ['the persona', PERSONA_PROMPT],
    ['the greeting', WELCOME_MESSAGE],
    ...CODE.map((f) => [f, read(f)]),
  ];
}

const number = (s) => Number(String(s).replace(/,/g, ''));
const digits = (s) => String(s).replace(/\D/g, '').replace(/^234/, '0');
const COUNTS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/** What a text says that the record does not. */
function checkText(where, text, { facts }) {
  const { plans, medicines, contacts, enrolled } = facts;
  const naira = new Set(plans.flatMap((p) => [p.individualNairaPerYear, p.familyNairaPerYear, p.fromNairaPerYear]).filter(Boolean));
  const percents = new Set([...plans.flatMap((p) => [p.employeePercent, p.employerPercent, p.totalPercent]), medicines.enrolleePercent, medicines.schemePercent].filter(Boolean));
  const phones = new Set(contacts.helpline.numbers.map(digits));
  const emails = new Set(contacts.emails.values);
  const sites = new Set(contacts.websites.values);
  const hours = new Set([contacts.office.opens, contacts.office.closes]);
  // A width or a call-quality figure in a page's code is not a fact about the scheme.
  const isCode = /\.tsx?$/.test(where) && !/info-search/.test(where);
  const out = [];
  const say = (what, said, right) => out.push(`${where}: ${what} "${said.trim()}" is not in the record (${right})`);

  for (const m of text.matchAll(/₦\s?([\d,]*\d)|\b(\d[\d,]*\d) naira/gi)) if (!naira.has(number(m[1] || m[2]))) say('the amount', m[0], [...naira].join(', '));
  if (!isCode) for (const m of text.matchAll(/\b(\d+(?:\.\d+)?)\s?(?:%|percent\b)/gi)) if (!percents.has(Number(m[1]))) say('the share', m[0], [...percents].join(', '));
  for (const m of text.matchAll(/(?<![\d+])(?:\+?234[- ]?|0)[789]00[- ]?\d{3}[- ]?\d{4}\b/g)) {
    const gone = facts.withdrawn[digits(m[0])];
    if (gone) out.push(`${where}: ${m[0]} was withdrawn: ${gone}`);
    else if (!phones.has(digits(m[0]))) say('the number', m[0], contacts.helpline.numbers.join(', '));
  }
  for (const m of text.matchAll(/\b[\w.+-]+@[\w-]*plaschema[\w.-]*\w/gi)) if (!isCode || !/^(?:name|admin)@/.test(m[0])) if (!emails.has(m[0].toLowerCase())) say('the email', m[0], [...emails].join(', '));
  for (const m of text.matchAll(/(?<![@\w.-])((?:[a-z0-9-]+\.)*plaschema\.(?:[a-z]+\.)*[a-z]{2,})\b/gi)) {
    if (/\.(?:md|js|ts|json)$/i.test(m[1])) continue;
    if (!sites.has(m[1].toLowerCase().replace(/^www\./, ''))) say('the website', m[1], [...sites].join(', '));
  }
  for (const m of text.matchAll(/\b\d{1,2}(?::\d{2})? ?[AP]M\b/g)) if (!hours.has(m[0])) say('the hour', m[0], [...hours].join(' to '));
  for (const m of text.matchAll(/\b(\d{2,4})\+?\s*(?:\*\*)?(?:(?:accredited|healthcare|health) )*(?:facilities|providers|hospitals)\b/gi)) if (Number(m[1]) !== facts.facilities.about) say('the number of facilities', m[0], `about ${facts.facilities.about}`);
  for (const m of text.matchAll(/\b(\d{2,3},\d{3})\+? (?:people|enrol+ees|citizens|members)\b/gi)) if (number(m[1]) !== enrolled.moreThan) say('the number enrolled', m[0], `more than ${enrolled.moreThan}`);
  for (const m of text.matchAll(/\bDirector[- ]General\b[^.?!\n]{0,40}?\b(?:is|:)\**\s*((?:Dr|Mr|Mrs|Ms|Prof|Pharm|Barr|Engr|Hon)\.? [A-Z][\w'’-]+(?: [A-Z][\w'’-]+)*)/g)) if (!facts.leadership.some((l) => l.name === m[1])) say('the Director General', m[1], facts.leadership.map((l) => l.name).join(', '));
  for (const m of text.matchAll(/\b(zero|one|two|three|four|six|seven|eight|nine|ten|\d) (?:(?:main|distinct|different|health|healthcare) )+plans\b/gi)) say('the number of plans', m[0], `${COUNTS[plans.length]}`);
  return out;
}

/** Facts that say neither where they came from nor why there is no source yet. */
function unsourced({ facts }) {
  const { plans, medicines, documents, contacts, times, enrolled, facilities, leadership } = facts;
  const all = [...plans.map((p) => [p.name, p]), ['medicines', medicines], ['documents', documents], ['times', times], ['enrolled', enrolled], ['facilities', facilities], ...leadership.map((l) => [l.role, l]), ...Object.entries(contacts)];
  return all.filter(([, f]) => !f.source && !f.awaitingSource).map(([what]) => `${what} has no source: say where it comes from, or why there is none yet in awaitingSource`);
}

/** The amounts the payment link asks for and the page starts with. */
function wrongDefaults({ facts }) {
  const plan = facts.plans.find((p) => p.individualNairaPerYear);
  const out = [];
  const expected = [
    ['apps/api/src/payments/payments.service.ts', /INFORMAL_INDIVIDUAL_KOBO = ([\d_]+) \*/, plan.individualNairaPerYear],
    ['apps/api/src/payments/payments.service.ts', /INFORMAL_FAMILY_KOBO = ([\d_]+) \*/, plan.familyNairaPerYear],
    ['apps/web/src/app/payments/page.tsx', /includes\('individual'\)\) setAmountNaira\('(\d+)'\)/, plan.individualNairaPerYear],
    ['apps/web/src/app/payments/page.tsx', /includes\('family'\)\) setAmountNaira\('(\d+)'\)/, plan.familyNairaPerYear],
  ];
  for (const [file, re, right] of expected) {
    const found = (re.exec(read(file)) || [])[1];
    if (Number(String(found).replace(/_/g, '')) !== right) out.push(`${file}: charges ${found ?? 'an amount this check cannot find'} where the record says ${right}`);
  }
  return out;
}

const problems = (records = loadRecords()) => [...unsourced(records), ...wrongDefaults(records), ...copies().flatMap(([where, text]) => checkText(where, text, records))];

/** What PLASCHEMA still has to confirm: [what, why]. */
function toConfirm({ facts }) {
  const { plans, medicines, contacts, times, enrolled } = facts;
  return [
    ...plans.map((p) => [p.name, p]), ['Medicines', medicines], ...Object.entries(contacts), ['Times', times], ['People enrolled', enrolled],
  ].map(([what, f]) => [what, f.awaitingSource || f.confirm]).filter(([, why]) => why).concat(facts.notGivenToCallers.map((n) => [n.what, n.why]));
}

module.exports = { problems, loadRecords, copies, checkText, toConfirm };

if (require.main === module) {
  const found = problems();
  for (const f of found) console.log(`✘ ${f}`);
  if (found.length) process.exitCode = 1;
  else {
    console.log('✓ Every copy agrees with the official record.');
    console.log('\nStill to be confirmed by PLASCHEMA:');
    for (const [what, why] of toConfirm(loadRecords())) console.log(`  • ${what}: ${why}`);
  }
}
