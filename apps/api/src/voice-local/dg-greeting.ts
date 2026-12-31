import * as fs from 'fs';
import * as path from 'path';
import { wavToSlin8k } from './pcm';

/**
 * The Director General's welcome, which opens every call the helpline answers
 * (owner, 31 Dec 2026): the `<dg>` part of the greeting in
 * scripts/setup-plaschema.js.
 *
 * They are three approved files, `data/voice-assets/dg/` good-morning.wav,
 * good-afternoon.wav and good-evening.wav, each saying the line below word for
 * word, made once in the DG's voice cloned on Spitch: the DG gave a recording
 * for that use (owner, 31 Dec 2026). Nothing is made in that voice on a call.
 * Without all three, or for any other words, the assistant says that part in
 * its own voice.
 */
const LINE = ', and welcome to the Plass-chema customer support helpline. Our virtual assistant is here to help you.';
const FILES: ReadonlyArray<readonly [line: string, file: string]> = [
  [`Good morning${LINE}`, 'good-morning.wav'],
  [`Good afternoon${LINE}`, 'good-afternoon.wav'],
  [`Good evening${LINE}`, 'good-evening.wav'],
];

/** What the DG says in each recording: morning, afternoon, evening. */
export const DG_LINES: readonly string[] = FILES.map(([line]) => line);

/** The recording (8 kHz slin) of exactly these words; null when the DG has not recorded them. */
export type DgRecording = (text: string) => Buffer | null;

/** Where `data/voice-assets/dg` is: dev (`apps/api`), tests, and Docker (`/app`). */
function defaultDir(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'data/voice-assets/dg'),
    path.resolve(process.cwd(), '../../data/voice-assets/dg'),
    path.resolve(__dirname, '../../../../data/voice-assets/dg'),
    path.resolve(__dirname, '../../../../../data/voice-assets/dg'),
  ];
  return candidates.find((dir) => FILES.every(([, file]) => fs.existsSync(path.join(dir, file)))) ?? null;
}

/** The three recordings, or null when one is missing or cannot be read: a call must never fail for them. */
export function dgRecordings(dir: string | null = defaultDir()): DgRecording | null {
  if (!dir) return null;
  try {
    const clips = new Map(FILES.map(([line, file]) => [line, wavToSlin8k(fs.readFileSync(path.join(dir, file)))]));
    if ([...clips.values()].some((audio) => !audio.length)) return null;
    return (text) => clips.get(text) ?? null;
  } catch {
    return null;
  }
}
