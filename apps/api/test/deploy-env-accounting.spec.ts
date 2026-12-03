/**
 * Every environment variable the API reads is declared in the deployment's
 * env template (deploy/single-server/server.env.example, plus what
 * docker-compose.yml sets itself), or is left out on purpose with a reason.
 *
 * ── The bug this exists to catch ────────────────────────────────────────────
 *
 * `ENCRYPTION_KEY` was once missing from the deploy manifest. Nothing failed at
 * boot, because it is optional: the API starts and every screen works. What it
 * silently costs is storing a provider credential: every tenant credential is
 * AES-256-GCM encrypted with it, and `sealSecret` REFUSES to write when it is
 * unset. A missing optional var is invisible precisely because it is optional,
 * so the template is compared with the API's own list.
 *
 * ── Why omissions are declared rather than inferred ─────────────────────────
 *
 * Some vars are left out ON PURPOSE, and the reason matters more than the
 * omission. `ELEVENLABS_ALLOW_SHARED_WORKSPACE` is the clearest: setting it on
 * a multi-tenant deployment puts every tenant's numbers, WhatsApp lines and
 * transcripts in one workspace.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const SERVER_ENV = join(__dirname, '..', '..', '..', 'deploy', 'single-server', 'server.env.example');
const COMPOSE = join(__dirname, '..', '..', '..', 'deploy', 'single-server', 'docker-compose.yml');
const ENV_VALIDATION = join(__dirname, '..', 'src', 'config', 'env.validation.ts');

/**
 * Vars the API knows about that the template deliberately does not declare.
 * Each needs a reason, because "not in the template" otherwise reads the same
 * whether it was a decision or an oversight.
 */
const DELIBERATELY_OMITTED: Record<string, string> = {
  ELEVENLABS_ALLOW_SHARED_WORKSPACE:
    'Single-tenant opt-in. Setting it would put every tenant\'s numbers, ' +
    'WhatsApp lines and transcripts in one ElevenLabs workspace.',
  ELEVENLABS_SIGNATURE_HEADER:
    'Override for the post-call signature header name. The documented default ' +
    'is used unless a live delivery proves otherwise.',
  ELEVENLABS_CONVERSATION_START_WEBHOOK:
    'Opt-in for the conversation-initiation webhook, off until a workspace-level webhook is configured in ElevenLabs.',
  ALLOW_MISSING_BOOKING_CONSTRAINT:
    'Deliberate opt-out for a deployment that takes no bookings. Declaring it ' +
    'in the template invites someone to set it to get past a failing boot.',
  ALLOW_MISSING_ENUM_VALUES:
    'Same reason as the booking constraint: it exists to be set knowingly, not ' +
    'to be the obvious way past a boot that is refusing for a good reason.',
};

/** Every KEY= in the env template (set or commented out) and every variable docker-compose.yml sets. */
function declaredForDeploy(): Set<string> {
  const env = readFileSync(SERVER_ENV, 'utf8');
  const compose = readFileSync(COMPOSE, 'utf8');
  return new Set([
    ...[...env.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]),
    ...[...compose.matchAll(/^\s*-?\s*([A-Z][A-Z0-9_]+)\s*[:=]/gm)].map((m) => m[1]),
  ]);
}

function knownToTheApi(): string[] {
  const src = readFileSync(ENV_VALIDATION, 'utf8');
  return [...src.matchAll(/\{\s*key:\s*'([A-Z0-9_]+)'/g)].map((m) => m[1]);
}

describe('Deploy env accounting', () => {
  it('reads both lists, rather than silently comparing nothing', () => {
    // A matcher that finds no keys passes every assertion below.
    expect(knownToTheApi().length).toBeGreaterThan(20);
    expect(declaredForDeploy().size).toBeGreaterThan(20);
  });

  it('declares every variable the API reads, or says why not', () => {
    const declared = declaredForDeploy();
    const missing = knownToTheApi()
      .filter((key) => !declared.has(key) && !(key in DELIBERATELY_OMITTED));

    expect(missing).toEqual([]);
  });

  it('declares the key without which no tenant credential can be stored', () => {
    // Called out on its own because its absence is silent: the boot succeeds,
    // every screen works, and only saving a credential fails.
    expect(declaredForDeploy().has('ENCRYPTION_KEY')).toBe(true);
  });

  it('keeps no stale omission for a variable the API no longer reads', () => {
    const known = new Set(knownToTheApi());
    const declared = declaredForDeploy();
    const stale = Object.keys(DELIBERATELY_OMITTED)
      .filter((key) => !known.has(key) && !declared.has(key));

    expect(stale).toEqual([]);
  });

  it('never hands a secret a literal value in the template', () => {
    // The template is committed: a secret there would be in the repository.
    const env = readFileSync(SERVER_ENV, 'utf8');
    const offenders = [...env.matchAll(/^([A-Z][A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|_KEY))=(\S+)/gm)].map((m) => `${m[1]}=${m[2]}`);
    expect(offenders).toEqual([]);
  });
});
