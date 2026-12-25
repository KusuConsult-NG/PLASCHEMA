const { problems, loadRecords, copies, checkText } = require('./official-facts');
const { differences, sections, wantedDocuments } = require('./check-live-facts');
const { FAQS, PERSONA_PROMPT, WELCOME_MESSAGE } = require('./setup-plaschema');

const records = loadRecords();
const wrong = (text: string) => checkText('a copy', text, records).join('\n');

it('every copy agrees with the official record, and every fact has a source or says it is waiting for one', () => {
  expect(problems()).toEqual([]);
});

it('looks at every place a caller, a WhatsApp user or the portal gets a fact from', () => {
  const names = copies().map(([where]: [string]) => where).join('\n');
  for (const place of ['01-about-plaschema.md', '02-health-plans.md', '04-faqs.md', 'FAQ "', 'the persona', 'plaschema-info-search.ts', 'portal/page.tsx', 'payments/page.tsx', 'conversation-closing.service.ts', 'conversation-check.ts']) expect(names).toContain(place);
});

it.each([
  ['a price', 'The family plan costs ₦65,000 a year.', /65,000/],
  ['a price in words', 'It costs 15,000 naira per person.', /15,000/],
  ['a deduction', 'The employee pays 2% of basic salary.', /2%/],
  ['a phone number', 'Call 0700-111-2222.', /0700-111-2222/],
  ['a withdrawn number', 'Call 0800-000-0000.', /0800-000-0000/],
  ['an email', 'Write to help@plaschema.pl.gov.ng.', /help@/],
  ['the old email', 'Write to info@plaschema.pl.gov.ng.', /info@plaschema\.pl/],
  ['the old enrolment figure', 'There are 327,998 people enrolled.', /327,998/],
  ['an official', 'The Director General is Dr. John Doe.', /John Doe/],
  ['a website', 'Visit https://plaschema.gov.ng today.', /plaschema\.gov\.ng/],
  ['office hours', 'We open from 9:00 AM.', /9:00 AM/],
  ['the number of facilities', 'There are over 400 accredited healthcare facilities.', /400/],
  ['the number of facilities, written 400+', 'Access to 400+ facilities across all LGAs.', /400/],
  ['the number of plans', 'PLASCHEMA offers four main health plans.', /four/],
])('catches %s that is not in the record', (_what, text, found) => expect(wrong(text)).toMatch(found));

it.each([
  'The Informal Sector Plan costs ₦12,000 for one person or 50,000 naira for a family.',
  '1.75% from you and 3.25 percent from your employer, 5% in all.',
  'There are about 200 accredited facilities. PLASCHEMA has five plans.',
  'The Director General of PLASCHEMA is Dr. Dawal Solomon Kwande.',
  'More than 500,000 people are enrolled. Students pay from 5,000 naira a year.',
  'Call 0700-700-1111 or 0700-257-4222, or +234 700 700 1111, Monday to Friday, 8:00 AM to 4:00 PM.',
])('passes what is in it: %s', (text) => expect(wrong(text)).toBe(''));

it('a fact with neither a source nor a reason is refused', () => {
  const broken = JSON.parse(JSON.stringify(records));
  delete broken.facts.plans[1].source;
  expect(problems(broken).join('\n')).toMatch(/Informal Sector Plan.*source/);
});

describe('what the live server holds', () => {
  const live = () => ({
    aiPersonaPrompt: PERSONA_PROMPT,
    welcomeMessage: WELCOME_MESSAGE,
    faqs: FAQS.map((f: any) => ({ question: f.q, answer: f.a, isActive: true })),
    documents: wantedDocuments().map((d: any) => ({ title: d.title, chunks: [d.content] })),
    search: wantedDocuments().flatMap((d: any) => sections(d.content)),
  });

  it('the search index holds a document in sections: one question or one heading each, nothing lost', () => {
    for (const d of wantedDocuments()) {
      const parts = sections(d.content);
      expect(parts.join('')).toBe(d.content);
      expect(parts.length).toBeGreaterThan(3);
      for (const p of parts) expect(p.split(/^\*\*Q:/m).length).toBeLessThanOrEqual(2);
    }
    const l = live();
    l.search = wantedDocuments().map((d: any) => d.content);
    expect(differences(l).join('\n')).toMatch(/search index does not hold/);
  });

  it('nothing to say when it is this release\'s', () => expect(differences(live())).toEqual([]));

  it('says which part is old, missing or not in the search index', () => {
    const old = live();
    old.aiPersonaPrompt = 'an older one';
    old.faqs[3].answer = 'It costs ₦65,000.';
    old.documents.shift();
    old.search.pop();
    const said = differences(old).join('\n');
    expect(said).toMatch(/instructions/);
    expect(said).toMatch(/1 FAQ answers? .*informal sector plan cost/i);
    expect(said).toMatch(/1 documents? .*About Plaschema/i);
    expect(said).toMatch(/search index/i);
  });

  it('a staff FAQ is theirs, but a wrong fact in it is named', () => {
    const l = live();
    l.faqs.push({ question: 'Where do I park?', answer: 'Behind the office.', isActive: true });
    expect(differences(l)).toEqual([]);
    l.faqs.push({ question: 'What is the hotline?', answer: 'Ring 0800-000-0000.', isActive: true });
    expect(differences(l).join('\n')).toMatch(/What is the hotline\?.*0800-000-0000/);
  });

  it('an index that cannot be read is said, not passed over', () => {
    expect(differences({ ...live(), search: null }).join('\n')).toMatch(/could not be read/);
  });
});
