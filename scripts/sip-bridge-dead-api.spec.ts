/**
 * When the API dies during a call, every AudioSocket leg ends and Asterisk asks the API how the call ended. The API is
 * down, so CURL() gives nothing. Nothing was read as "the call is over", and the caller was hung up on without a word
 * instead of hearing the message for a line that is not available (found on the State's line, 23 Dec 2026).
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const template = readFileSync(join(__dirname, '..', 'infra', 'sip-bridge', 'templates', 'extensions.conf.template'), 'utf8');
const code = template.split('\n').filter((l) => !/^\s*;/.test(l)).join('\n');

it.each(['', 'fallback', 'unknown'])('outcome "%s" at the end of the voice leg plays the message, never a bare hang-up', (word) => {
  const after = code.split('[bridge]')[1].split('/api/voice-local/outcome/')[1].split('Hangup()')[0];
  expect(after).toContain(`GotoIf($["\${LVO}" = "${word}"]?unavailable)`);
});
