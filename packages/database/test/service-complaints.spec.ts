/** What enrollees report about their cover, in their own words, and what must not be taken for a report. */
import { classifyComplaint, looksLikeComplaint } from '../src/cases';

it.each([
  'There are no drugs at our clinic',
  'the hospital has no doctors',
  'My clinic ran out of medicine',
  'The hospital refused my card',
  'They refused to treat my wife at the hospital',
  'The nurse asked me for money before attending to my son',
  'the hospital charged me for drugs',
  'The hospital asked us to pay before they would see him',
  'My card is not working',
  'Why has my card not been activated?',
  'My PLASCHEMA card has not been activated',
])('%j is a report, filed under health or misconduct', (text) => {
  expect(looksLikeComplaint(text)).toBe(true);
  expect(['health', 'misconduct']).toContain(classifyComplaint(text).category);
});

it.each([
  'My doctor said I should not eat salt',
  'I have no medicine left at home',
  'I want to change my clinic because I have moved',
  'My wife is a nurse and has no card yet',
  'I want to register my mother at the hospital',
])('%j is not a report', (text) => {
  expect(looksLikeComplaint(text)).toBe(false);
});
