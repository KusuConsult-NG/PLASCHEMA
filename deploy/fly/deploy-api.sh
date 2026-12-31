#!/usr/bin/env bash
# Deploys plaschema-api to Fly.io so that a broken release does not stay live
# (.github/workflows/deploy-fly.yml runs it; what deploy.sh does for the
# inherited single server):
#
#   1. Fly runs `release_command` (fly.api.toml) in the NEW image before any
#      live machine changes: conversation-check.js --refusals-only asks the real
#      model. A refusal, or no credit, stops the deploy and callers notice nothing.
#   2. The new release starts and must answer /api/health.
#   3. A test call is placed into it (post-deploy-call.js; kept nowhere).
#   4. If 2 or 3 fails, the previous image and settings are put back.
#
# SKIP_VOICE_CHECKS_REASON='why' skips 1 and 3 (say, the line has no credit and
# only the dashboard's API changed). The reason stays in the run's log.
#
# Tested against a stand-in flyctl by deploy/fly/tests/deploy-api-test.sh.
set -euo pipefail
cd "$(dirname "$0")/../.."
APP=plaschema-api
SKIP="${SKIP_VOICE_CHECKS_REASON:-}"

say() { echo "==> $*"; }
die() { echo "::error::$*"; exit 1; }

# The machine that serves callers, never Fly's short-lived release-command one.
live() { flyctl machine list --app "$APP" --json | jq -c '[.[] | select(.config.metadata.fly_process_group == "app")][0] // empty'; }
image_of() { [ -z "$1" ] || jq -r '.config.image // empty' <<< "$1"; }

healthy() {
  for _ in $(seq "${HEALTH_TRIES:-24}"); do
    curl -fsS -m 10 "https://$APP.fly.dev/api/health" && { echo; return 0; }
    sleep "${HEALTH_WAIT:-5}"
  done
  return 1
}

before="$(live)" || die "Could not read what is live now, so it could not be put back. Nothing was deployed."
old_image="$(image_of "$before")"

put_back() {
  [ -n "$old_image" ] || die "$1 There is no previous release to put back."
  say "$1 Putting the previous release back"
  # Its own settings, except the ones Fly sets itself. SKIP_SCHEMA_PUSH: the old
  # release's schema must not be pushed over the updated database, which Prisma
  # refuses once a new column holds data, so the old release would never start.
  local args=(--env SKIP_SCHEMA_PUSH=1) kv
  while IFS= read -r kv; do args+=(--env "$kv"); done < <(jq -r '.config.env // {} | to_entries[] | select((.key | test("^FLY_|^PRIMARY_REGION$|^SKIP_SCHEMA_PUSH$") | not) and (.value | contains("\n") | not)) | "\(.key)=\(.value)"' <<< "$before")
  if flyctl deploy --config fly.api.toml --image "$old_image" --rollback --skip-release-command --ha=false --yes "${args[@]}" && healthy; then
    die "$1 The previous release was put back and is running. The database keeps its additive update."
  fi
  die "$1 The rollback ALSO failed: the line may be down. Previous image: $old_image"
}

flags=(--release-command-timeout 10m)
if [ -n "$SKIP" ]; then
  flags=(--skip-release-command)
  say "Model check and test call SKIPPED: $(tr -d '\r\n' <<< "$SKIP" | cut -c1-200)"
fi

if ! flyctl deploy --config fly.api.toml --remote-only --ha=false --yes "${flags[@]}"; then
  now="$(live)" || now=""
  if [ -n "$old_image" ] && [ "$(image_of "$now")" = "$old_image" ]; then
    die "The new release was refused before it went live (see above: the build or the model check). The live line was not touched."
  fi
  put_back "The new release did not start."
fi

healthy || put_back "The new release does not answer /api/health."
[ -z "$SKIP" ] || exit 0

say "Placing a test call into the new release"
flyctl ssh console --app "$APP" -C "sh -c 'cd /app && node apps/api/dist/voice-local/post-deploy-call.js'" \
  || put_back "The new release failed its test call (see above)."
say "Deployed, healthy, and the test call was answered"
