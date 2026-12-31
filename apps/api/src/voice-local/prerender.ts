/**
 * Render the assistant's fixed sentences in each assistant voice, ahead of time
 * onto the server's disk, where the voice line plays them from. Run it again
 * after any change of voice or SPEED: both change every clip's key.
 *
 *   node apps/api/dist/voice-local/prerender.js <agency-slug>           report
 *   node apps/api/dist/voice-local/prerender.js <agency-slug> --apply   render what is missing
 *   ... --recheck   also HEAR every clip already on disk, and (with --apply) replace one that reads punctuation aloud
 *
 * Every clip rendered is heard by Deepgram before it is kept (speech-check.ts),
 * so DEEPGRAM_API_KEY is required.
 *
 * Needs DATABASE_URL, VOICE_CACHE_DIR (or STORAGE_DIR) and the assistant voice's keys
 * (SPITCH_API_KEY and the like): the same settings the API has.
 */
import * as path from 'path';
import {
  TEAM_PERSONAS,
  nameAndPlaceQuestion,
  openingForUnknownCaller,
  personaFor,
  renderWelcome,
  type AgentOrganization,
  type TeamPersona,
} from '../agent-tools/agent-tool-catalog';
import { assistantGenderFromEnv, assistantTtsFromEnv, CachedSpeech, hausaTtsFromEnv } from './tts';
import { TtsCache } from './tts-cache';
import { clipCheckFromEnv } from './speech-check';
import { WELCOME_DEFAULT } from '../agent-tools/caller-profile';
import { LANGUAGE_QUESTION, RETURNING_GREETING, SHORT_RECORDING_NOTICE } from './call-setup';
import { pronounced } from './pronounce';
import { COMPLAINT_CLOSING_TEMPLATE, HELPLINE_FAREWELL } from '../helpline';
import { hausaWelcomeRecording } from './hausa-welcome';
import { BEFORE_YOU_GO_LINES, CHECK_IN_LINES, FOLLOW_UP_LINES, MORE_LINES, REPEAT_LINES } from './fillers';
import { ALL_FILLERS, ALL_HAUSA_FILLERS, ALL_PIDGIN_FILLERS, clipSentences, farewellFor, openingSegments, openingSentences, spokenParts, welcomeClipsFor } from './voice-session';
import { SentenceSplitter } from './llm';

/** A moment in each greeting period at the agency's clock (Lagos is UTC+1 with no DST). */
const SAMPLE_TIMES = ['2026-01-05T07:00:00Z', '2026-01-05T12:30:00Z', '2026-01-05T18:00:00Z'].map((t) => new Date(t));

/**
 * The assistant's sentences that are the SAME on every call: the parts of the
 * opening that name nobody (the recording notice, "How may I help you
 * today?"), the acknowledgements and the holding line. Changing the speed
 * changes every clip's key, so each must be made again, and the 155-character
 * notice made live overran Spitch's time limit and failed every call over
 * until one happened to succeed. Rendered here, a call finds them on disk.
 *
 * The Director General's part is included in the assistant's voice, for a line
 * without the recordings (dg-greeting.ts).
 *
 * A sentence carrying the assistant's name differs per call and is left out:
 * two sample personas with different names are rendered and only sentences
 * both share are kept.
 */
export function assistantStaticLines(org: AgentOrganization): string[] {
  const sample = (name: string): TeamPersona => ({ ...TEAM_PERSONAS.sarah, id: name.toLowerCase(), name, greetingPhrase: `my name is ${name}` });
  const sentences = (persona: TeamPersona) => {
    const out = new Set<string>();
    for (const at of SAMPLE_TIMES) {
      const opening = openingForUnknownCaller(renderWelcome(org, at, persona)).replace(/\{\{\s*sip_welcome\s*\}\}/g, WELCOME_DEFAULT);
      for (const seg of openingSentences(opening)) if (seg.kind !== 'break') out.add(seg.text);
    }
    return out;
  };
  const a = sentences(sample('Gwaman'));
  const b = sentences(sample('Chundung'));
  const shared = [...a].filter((t) => b.has(t) && !/\{\{|\{[a-z]+\}/.test(t));
  // The language question ends the opening in place of the welcome, which is then said after "English".
  // Pidgin uses the same assistant voice (Lucy), so its welcome, farewell, and fillers are pre-rendered here too.
  return [
    ...new Set([
      ...shared,
      WELCOME_DEFAULT,
      ...[nameAndPlaceQuestion(org.welcomeMessage)].filter((q): q is string => !!q),
      LANGUAGE_QUESTION,
      // A returning caller's opening: its fixed sentences; the one with their name is made live.
      RETURNING_GREETING,
      SHORT_RECORDING_NOTICE,
      ...welcomeClipsFor('pcm'),
      ...clipSentences(farewellFor('pcm')),
      ...ALL_FILLERS,
      'Sorry about that.',
      ...CAN_HEAR_LINES,
      CHECK_IN_LINES.en,
      CHECK_IN_LINES.pcm,
      REPEAT_LINES.en,
      REPEAT_LINES.pcm,
      ...clipSentences(BEFORE_YOU_GO_LINES.en),
      ...clipSentences(BEFORE_YOU_GO_LINES.pcm),
      FOLLOW_UP_LINES.name.en,
      ...MORE_LINES.en,
      FOLLOW_UP_LINES.name.pcm,
      ...MORE_LINES.pcm,
      ...ALL_PIDGIN_FILLERS,
    ]),
  ];
}

/**
 * Fixed Hausa clips rendered in the Hausa voice (Amina): farewell and owner-approved
 * fillers, plus the welcome when the owner's recording of it (hausa-welcome.ts) is missing.
 */
export function hausaStaticLines(recorded = hausaWelcomeRecording() !== null): string[] {
  return [
    ...new Set([
      ...(recorded ? [] : welcomeClipsFor('ha')),
      ...clipSentences(farewellFor('ha')),
      ...ALL_HAUSA_FILLERS,
      CHECK_IN_LINES.ha,
      REPEAT_LINES.ha,
      ...clipSentences(BEFORE_YOU_GO_LINES.ha),
      FOLLOW_UP_LINES.name.ha,
      ...MORE_LINES.ha,
    ].map((l) => pronounced(l, undefined, 'ha'))),
  ];
}

/**
 * What the model says to a caller asking whether they are heard, as it said it on live calls. The voice takes
 * 0.6 to 2.8 s to make a sentence, and this caller already doubts the line; from disk it starts at once.
 */
export const CAN_HEAR_LINES = ['', ', ma', ', sir'].flatMap((t) => [
  `Yes, I can hear you clearly${t}.`,
  `I can hear you clearly${t}.`,
  `Please go ahead${t}.`,
  `Please go ahead${t}. I'm listening.`,
]).flatMap((l) => clipSentences(l));

/**
 * The call script's own words (agent-tool-catalog SYSTEM_PROMPT), quoted
 * exactly as the script gives them to the model. Each must stay a quote in the
 * script (a test checks it); a line the script no longer has is a wasted render.
 */
export const SCRIPT_QUOTES = [
  'Yes, I can hear you clearly.',
  'Thank you for sharing that — I am ready to assist you. To get started, may I kindly know your full name?',
  'That is perfectly fine. We can proceed with your report. However, providing your name may help us with subsequent communication and follow-up.',
  'Where are you calling from?',
  'Thank you for that information.',
  'Could you please give me a telephone number we can reach you on?',
  'Thank you for providing those details. Now, how may PLASCHEMA assist you today? Please tell me the reason for your call.',
  'Please, go ahead with your question.',
  'Thank you for telling us about this. I am sorry you have had this experience. I would like to ask you a few questions so that our team can follow it up properly with the facility.',
  'Which hospital, clinic or pharmacy is involved, and where is it?',
  'Could you explain what happened?',
  'When did this incident occur?',
  'Were you asked to pay any money? If so, how much, and for what?',
  'Do you have your PLASCHEMA ID number with you?',
  'Is anyone currently in need of urgent medical attention?',
  'Is there any additional information, evidence or detail you would like us to include in your complaint?',
  'Thank you very much for providing those details. Let me briefly summarise what you have reported to ensure that I have captured everything correctly. You are reporting [description] at [facility], in [LGA]. You indicated that [relevant additional details]. Is this an accurate summary of your complaint?',
  'Thank you. I have captured the information as you have explained it.',
  'Thank you for correcting that information. I will update the complaint accordingly.',
  'Thank you for your patience. Your complaint has now been registered in our system. Your unique complaint reference number is [REFERENCE NUMBER]. Please keep this number safe, as it will help you track the progress of your complaint and make subsequent enquiries.',
  COMPLAINT_CLOSING_TEMPLATE,
  'Thank you for calling the PLASCHEMA Helpline. Is there anything else I can assist you with today, or may I go ahead and end the call?',
  HELPLINE_FAREWELL.en,
  'Thank you for that information!',
  'Thank you for confirming that.',
  'Okay, thank you.',
  "I'm sorry, I can only speak English on this line. I will speak slowly — please tell me in English if you can.",
];

/**
 * The script's fixed sentences exactly as a live reply sends them to the
 * voice: cut into sentences the way a reply is (SentenceSplitter), then
 * transformed as say() transforms them (spokenParts). A sentence with a
 * blank to fill ([REFERENCE NUMBER], a name) differs per call and is left out.
 * A clip helps only when the model says the sentence word for word; the
 * `cached` field of voice_local_turn shows how often that happens.
 */
export function scriptLines(quotes: readonly string[] = SCRIPT_QUOTES): string[] {
  const out = new Set<string>();
  for (const quote of quotes) {
    const splitter = new SentenceSplitter({ firstAtComma: false });
    const sentences = [...splitter.push(quote + ' ')];
    const rest = splitter.flush();
    if (rest) sentences.push(rest);
    for (const sentence of sentences) {
      if (/[[\]{}]|\d/.test(sentence)) continue;
      for (const part of spokenParts(sentence)) out.add(part);
    }
  }
  return [...out];
}

export async function prerender(
  lines: string[],
  speech: CachedSpeech,
  cache: TtsCache,
  apply: boolean,
  log: (m: string) => void = console.log,
  opts: { recheck?: boolean } = {},
): Promise<{ present: number; rendered: number; replaced: number; failed: string[] }> {
  let present = 0;
  let rendered = 0;
  let replaced = 0;
  const failed: string[] = [];
  for (const line of lines) {
    let bad = false;
    if (cache.get(speech.key(line))) {
      if (!opts.recheck) {
        present++;
        continue;
      }
      // A clip saved before clips were heard may read punctuation aloud, and
      // is played on every call: hear it again.
      try {
        const verdict = await speech.recheck(line);
        if (!verdict || verdict.ok) {
          present++;
          continue;
        }
        bad = true;
        log(`  on disk, says "${verdict.extras.join('", "')}": ${line}`);
      } catch (err: any) {
        failed.push(`${line} — could not be heard: ${err?.message ?? err}`);
        continue;
      }
    }
    if (!apply) {
      if (!bad) log(`  missing: ${line}`);
      continue;
    }
    try {
      const r = await speech.renderChecked(line);
      if (r.ok) {
        if (bad) replaced++;
        else rendered++;
      } else {
        failed.push(`${line} — said "${r.last?.extras.join('", "')}" in all ${r.attempts} renders (heard: "${r.last?.heard}")`);
      }
    } catch (err: any) {
      failed.push(`${line} — ${err?.message ?? err}`);
    }
  }
  await cache.flush();
  return { present, rendered, replaced, failed };
}

async function main() {
  const slug = process.argv[2];
  const apply = process.argv.includes('--apply');
  const recheck = process.argv.includes('--recheck');
  if (!slug || slug.startsWith('--')) {
    console.error('Usage: node apps/api/dist/voice-local/prerender.js <agency-slug> [--apply] [--recheck]');
    process.exit(2);
  }
  const { prisma } = await import('@ace/database');
  const org = await prisma.organization.findUnique({
    where: { slug },
    select: { id: true, name: true, slug: true, timezone: true, welcomeMessage: true, aiPersonaPrompt: true },
  });
  if (!org) throw new Error(`No agency with slug "${slug}".`);
  const dir = process.env.VOICE_CACHE_DIR?.trim() || path.join(process.env.STORAGE_DIR?.trim() || process.cwd(), 'tts-cache');
  const cache = new TtsCache(dir, Number(process.env.VOICE_CACHE_MAX_MB || 2048) * 1024 * 1024);

  // 1. The assistant's fixed sentences, in every assistant voice the line uses.
  // 2. The call script's fixed sentences, in the form a live reply sends them.
  const assistantLines = [...new Set([...assistantStaticLines(org), ...scriptLines()])];
  // Every clip is HEARD before it is kept: Spitch sometimes reads punctuation
  // aloud, and a clip on disk is played on every call (speech-check.ts).
  const check = clipCheckFromEnv();
  if (!check) {
    console.error('DEEPGRAM_API_KEY is not set: clips cannot be heard before they are kept, so nothing is rendered.');
    process.exit(1);
  }
  let failedCount = 0;
  // Only the voices that answer calls (LOCAL_VOICE_ASSISTANT_GENDER), both when unset.
  const only = assistantGenderFromEnv();
  const genders: Array<'male' | 'female' | undefined> =
    assistantTtsFromEnv()?.name === 'spitch' ? (only ? [only] : ['male', 'female']) : [undefined];
  for (const gender of genders) {
    const engine = assistantTtsFromEnv(gender);
    if (!engine) {
      console.log('No assistant speech engine is configured: assistant lines skipped.');
      break;
    }
    const label = `${engine.name}${(engine as any).voice ? ` (voice ${(engine as any).voice}${(engine as any).speed ? `, speed ${(engine as any).speed}` : ''})` : ''}`;
    const r = await prerender(assistantLines, new CachedSpeech(engine as any, cache, check), cache, apply, console.log, { recheck });
    failedCount += r.failed.length;
    console.log(
      `Assistant ${label}: ${assistantLines.length} fixed lines, ${r.present} already on disk` +
        (apply
          ? `, ${r.rendered} rendered now${recheck ? `, ${r.replaced} replaced (read punctuation aloud)` : ''}, ${r.failed.length} failed.`
          : `, ${assistantLines.length - r.present} missing or bad.`),
    );
    for (const f of r.failed) console.log(`  FAILED ${f}`);
  }

  // 3. Hausa fixed lines (instant welcome, farewell, and fillers) in the Hausa voice (Amina).
  // Skip the English Deepgram punctuation check so Hausa words are not judged against English ASR.
  const hausaEngine = hausaTtsFromEnv();
  if (hausaEngine) {
    const hLines = hausaStaticLines(false);
    const hLabel = `${hausaEngine.name}${(hausaEngine as any).voice ? ` (voice ${(hausaEngine as any).voice}, ha)` : ''}`;
    const hr = await prerender(hLines, new CachedSpeech(hausaEngine as any, cache), cache, apply, console.log, { recheck: false });
    failedCount += hr.failed.length;
    console.log(
      `Hausa ${hLabel}: ${hLines.length} fixed lines, ${hr.present} already on disk` +
        (apply ? `, ${hr.rendered} rendered now, ${hr.failed.length} failed.` : `, ${hLines.length - hr.present} missing.`),
    );
    for (const f of hr.failed) console.log(`  FAILED ${f}`);
  }

  await cache.flush();
  await prisma.$disconnect();
  process.exit(failedCount ? 1 : 0);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e?.message ?? e);
    process.exit(1);
  });
}
