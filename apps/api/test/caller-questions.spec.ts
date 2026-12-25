/**
 * Questions callers ask, put through the search as the line uses it, with this
 * release's own documents (24 Dec 2026: several came back with the question and
 * no answer, or with the list of facilities).
 */
import * as fs from 'fs';
import * as path from 'path';
import { searchPlaschemaFacilitiesFastPath } from '../src/agent-tools/plaschema-facility-search';
import { searchPlaschemaInfoFastPath } from '../src/agent-tools/plaschema-info-search';
import { relevantPassage } from '../src/agent-tools/relevant-passage';
import { plainSpokenText } from '../src/agent-tools/spoken-text';

const KB = path.resolve(__dirname, '../../../scripts/plaschema-knowledge-base');
const docs = fs.readdirSync(KB).filter((f) => f.endsWith('.md')).map((f) => plainSpokenText(fs.readFileSync(path.join(KB, f), 'utf8')));

/** What the model is given: the quick answers first, then the documents. */
const answer = (q: string) => searchPlaschemaFacilitiesFastPath(q)?.speak ?? searchPlaschemaInfoFastPath(q)?.speak ?? relevantPassage(docs, q, 6000) ?? '';

it.each([
  ['What documents do I need to enrol?', /passport photograph.*proof of residence.*birth certificates/i],
  ['How long does a complaint take?', /within 24 hours.*5–10 working days/],
  ['What is not covered?', /Cosmetic/],
  ['How many people are enrolled?', /more than 500,000/i],
  ['How many hospitals are accredited?', /about 200/],
  ['Who is the Director General of PLASCHEMA?', /^The Director General of PLASCHEMA is Dr\. Dawal Solomon Kwande/],
  ['What is the name of your DG?', /Dawal Solomon Kwande/],
  ['What is your email address?', /info@plaschema\.gov\.ng/],
  ['How do I renew my plan?', /once a year[\s\S]*enrollments\.plaschema\.app/],
  ['Can I change my hospital?', /at enrollment renewal/],
  ['How do I become an accredited provider?', /accreditation application/i],
  ['Where is your office?', /Jos, Plateau State.*8:00 AM to 4:00 PM/],
  ['How long does enrollment take?', /1–3 working days/],
  ['Can I go to any hospital?', /registered Primary Healthcare Facility/],
])('"%s" is answered', (q, right) => expect(answer(q)).toMatch(right));

it('a question about one plan gets that plan, not all five', () => {
  expect(answer('How much is the family plan?')).toMatch(/50,000 naira/);
  for (const q of ['How much is the family plan?', 'What plans do you have for students?', 'student plan price']) expect(answer(q)).not.toMatch(/five plans/);
  expect(answer('What plans do you have for students?')).toMatch(/TISHIP/);
  expect(answer('student plan price')).toMatch(/5,000 naira a year.*institution/i);
});

it('the answer to the question asked comes first', () => {
  expect(relevantPassage(docs, 'What is NOT covered by PLASCHEMA?', 600)).toMatch(/Cosmetic/);
});

it('asking which facilities there are still gets the directory', () => {
  for (const q of ['Which accredited hospitals do you have?', 'How do I find an accredited hospital near me?']) expect(answer(q)).toMatch(/17 LGAs/);
});

it('an office-holder the record does not name is not answered with the Director General', () => {
  for (const q of ['Who is the Director of Finance?', 'Who was the former Director General?', 'Who is the deputy Director General?', 'Who is the Director General of NHIA?', 'Who is the DG for NAFDAC?', 'Who was the DG before this one?', 'Who is the head of the hospital?', 'Who is in charge of Plateau Specialist Hospital?', 'I want to speak to the Director General', 'I want to report the DG', 'Who appointed the DG?', "What is the DG's phone number?"]) expect(searchPlaschemaInfoFastPath(q)?.speak ?? '').not.toMatch(/Kwande/);
});

it('the Director General is named however the question is put', () => {
  for (const q of ['Who is the Director General?', 'who be the DG for PLASCHEMA', 'What is the name of the head of PLASCHEMA?', 'Who is in charge of PLASCHEMA?', 'Who heads your agency?', 'Who is your boss?', 'DG of PLASCHEMA', 'Tell me the name of the Director-General', 'Wanene shugaban PLASCHEMA?'])
    expect({ q, said: searchPlaschemaInfoFastPath(q)?.speak ?? '' }).toEqual({ q, said: expect.stringMatching(/Dawal Solomon Kwande/) });
});

// The official website's plan table and FAQs (owner, 25 Dec 2026: "use what is on the document or website").
it.each([
  ['Is maternity covered on the student plan?', /does not cover maternity or dental/i],
  ['Is there a plan for secondary school students?', /secondary/],
  ['Is dental covered?', /Dental care is covered on the Formal Sector Plan and the family plan/],
  ['Do you cover eyeglasses?', /eye care on the Formal Sector Plan and the student plan/i],
  ['Does the informal plan cover dental?', /dental care.*family/i],
  ['How do I pay?', /cash.*PLASCHEMA office/i],
  ['What time do you close?', /8:00 AM to 4:00 PM/],
  ['Are you open on Saturday?', /Monday to Friday/],
  ['What is your address in Jos?', /headquarters is in Jos/],
  ['I am 70 years old, is it free?', /over 65/],
  ['My mother is 72, is there a free plan for her?', /over 65/],
  ['I am a pensioner, which plan can I join?', /over 65/],
])('"%s" is answered from the website or the documents', (q, right) => expect(searchPlaschemaInfoFastPath(q)?.speak ?? '').toMatch(right));

it('the opening hours of a hospital are not given as the office\'s', () => {
  for (const q of ['What time does the hospital close?', 'Is the clinic open on Saturday?']) expect(answer(q)).not.toMatch(/8:00 AM to 4:00 PM/);
});

it('a hospital asked for politely is one in the place named, not a pharmacy with "you" in its name', () => {
  for (const [q, lga] of [['Can you give me the phone number of the hospital in Wase', 'Wase'], ['Can you give me a hospital in Wase', 'Wase'], ['Can you please tell me the hospitals in Shendam', 'Shendam'], ['I need a hospital in Pankshin', 'Pankshin']]) {
    const r = searchPlaschemaFacilitiesFastPath(q)!;
    expect({ q, lgas: [...new Set(r.facilities.map((f) => f.lga))] }).toEqual({ q, lgas: [lga] });
  }
  expect(searchPlaschemaFacilitiesFastPath('Is Healthy You Pharmacy accredited?')?.speak).toMatch(/Healthy You Pharmacy/);
});

it('a community and an LGA named together are both answered', () => {
  const said = searchPlaschemaFacilitiesFastPath('hospitals in Bukuru and Pankshin')!.speak;
  expect(said).toMatch(/In Jos South/);
  expect(said).toMatch(/In Pankshin/);
});
