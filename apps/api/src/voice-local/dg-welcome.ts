import * as fs from 'fs';
import * as path from 'path';
import { wavToSlin8k } from './pcm';
import type { SpeechEngine } from './tts';

/**
 * The Director General's welcome message, recorded in the real voice of
 * Dr. Kwande Solomon Dawal: `data/voice-assets/dg/welcome.wav`.
 *
 * Played verbatim inside `<dg>...</dg>` in the opening greeting and NEVER
 * synthesised via AI TTS when the recording is on disk.
 */
export const DG_WELCOME_FILE = 'welcome.wav';

/** Locate `data/voice-assets/dg` across dev (`apps/api`), tests, and Docker (`/app`). */
export function dgWelcomeDir(): string | null {
  const candidates = [
    process.env.DG_AUDIO_DIR?.trim(),
    path.resolve(process.cwd(), 'data/voice-assets/dg'),
    path.resolve(process.cwd(), '../../data/voice-assets/dg'),
    path.resolve(__dirname, '../../../../data/voice-assets/dg'),
    path.resolve(__dirname, '../../../../../data/voice-assets/dg'),
  ].filter(Boolean) as string[];
  return candidates.find((dir) => fs.existsSync(path.join(dir, DG_WELCOME_FILE))) ?? null;
}

let loaded: { audio: Buffer | null } | null = null;

/** The DG's welcome recording as 8 kHz slin, read once; null when the file is missing. */
export function dgWelcomeRecording(): Buffer | null {
  if (!loaded) {
    const dir = dgWelcomeDir();
    loaded = { audio: dir ? wavToSlin8k(fs.readFileSync(path.join(dir, DG_WELCOME_FILE))) : null };
  }
  return loaded.audio;
}

/** Tests only. */
export function resetDgWelcomeRecording(): void {
  loaded = null;
}

/**
 * Serves ONLY the studio/voice-recorded DG welcome bundled in
 * `data/voice-assets/dg/welcome.wav`. Never synthesises the DG's voice via AI TTS.
 */
export class StaticDgAudio implements SpeechEngine {
  readonly name = 'dg-approved-wav';
  readonly voice = 'approved-dg';

  constructor(private readonly pcm: Buffer) {}

  static fromDisk(): StaticDgAudio | null {
    const pcm = dgWelcomeRecording();
    return pcm ? new StaticDgAudio(pcm) : null;
  }

  async synthesize(): Promise<Buffer> {
    return this.pcm;
  }
}
