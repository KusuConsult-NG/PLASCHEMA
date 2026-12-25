#!/usr/bin/env bash
# deploy/fly/deploy-api.sh against a stand-in flyctl: a good release stays, a
# release that fails its health check or test call is replaced by the previous
# image, and nothing is rolled back when the live machine never changed.
# CI runs it on every change.
set -euo pipefail
cd "$(dirname "$0")/../../.."
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $*"; [ -e "$T/calls" ] && cat "$T/calls"; exit 1; }

mkdir "$T/bin"
cat > "$T/bin/flyctl" <<'SH'
#!/usr/bin/env bash
echo "flyctl $*" >> "$T/calls"
case "$1 $2" in
  "machine list")
    [ -s "$T/image" ] || { echo '[]'; exit 0; }
    printf '[{"config":{"image":"release-cmd","metadata":{"fly_process_group":"fly_app_release_command"}}},{"config":{"image":"%s","env":{"SPITCH_VOICE":"old voice","FLY_PROCESS_GROUP":"app","PRIMARY_REGION":"lhr"},"metadata":{"fly_process_group":"app"}}}]' "$(cat "$T/image")" ;;
  "ssh console") exit "$(cat "$T/call-exit")" ;;
  deploy*)
    if [[ " $* " == *" --rollback "* ]]; then
      [ "$(cat "$T/rollback-exit")" = 0 ] || exit 1
      echo old > "$T/image"
    else
      [ "$(cat "$T/deploy")" = unchanged ] && exit 1
      echo new > "$T/image"
      [ "$(cat "$T/deploy")" = ok ]
    fi ;;
esac
SH
printf '#!/bin/sh\nexit "$(cat %s/health-exit)"\n' "$T" > "$T/bin/curl"
chmod +x "$T/bin/"*
export T PATH="$T/bin:$PATH" HEALTH_TRIES=2 HEALTH_WAIT=0

reset() { rm -f "$T/calls"; echo old > "$T/image"; echo ok > "$T/deploy"; for f in call health rollback; do echo 0 > "$T/$f-exit"; done; }
run() { rc=0; out="$(bash deploy/fly/deploy-api.sh 2>&1)" || rc=$?; }
rolled() { grep -q -- '--rollback' "$T/calls"; }

reset; run
[ "$rc" = 0 ] || fail "a good release failed: $out"
rolled && fail "a good release was rolled back"
grep -q 'ssh console --app plaschema-api -C .*post-deploy-call.js' "$T/calls" || fail "no test call was placed"
grep -q -- '--skip-release-command' "$T/calls" && fail "the model check was skipped"

reset; echo 1 > "$T/call-exit"; run
[ "$rc" != 0 ] || fail "a failed test call let the deploy succeed"
rolled || fail "a failed test call was not rolled back"
grep -- '--rollback' "$T/calls" | grep -q -- '--image old .*--skip-release-command' || fail "rolled back to the wrong image"
grep -- '--rollback' "$T/calls" | grep -q -- '--env SKIP_SCHEMA_PUSH=1' || fail "the old release would undo the database update"
grep -- '--rollback' "$T/calls" | grep -q -- '--env SPITCH_VOICE=old voice' || fail "the old settings were not put back"
grep -- '--rollback' "$T/calls" | grep -q 'FLY_PROCESS_GROUP\|PRIMARY_REGION' && fail "Fly's own variables were passed"
grep -q 'previous release was put back' <<< "$out" || fail "the rollback was not reported: $out"

reset; echo 1 > "$T/health-exit"; echo 0 > "$T/call-exit"; run
[ "$rc" != 0 ] && rolled || fail "an unhealthy release was kept"

reset; echo 1 > "$T/call-exit"; echo 1 > "$T/rollback-exit"; run
[ "$rc" != 0 ] && grep -q 'rollback ALSO failed' <<< "$out" || fail "a failed rollback was not reported: $out"

reset; echo unchanged > "$T/deploy"; run
[ "$rc" != 0 ] || fail "a refused model check let the deploy succeed"
rolled && fail "rolled back although the live release never changed"
grep -q 'live line was not touched' <<< "$out" || fail "not reported: $out"

reset; echo broken > "$T/deploy"; run
[ "$rc" != 0 ] && rolled || fail "a deploy that broke half way was left live"

reset; : > "$T/image"; echo 1 > "$T/call-exit"; run
[ "$rc" != 0 ] || fail "a first deploy with a failed test call succeeded"
rolled && fail "rolled back with no previous release"

reset; echo 1 > "$T/call-exit"; SKIP_VOICE_CHECKS_REASON='no phone line yet' run
[ "$rc" = 0 ] || fail "a skip with a reason failed: $out"
grep -q -- '--skip-release-command' "$T/calls" || fail "the model check was not skipped"
grep -q 'ssh console' "$T/calls" && fail "the test call was not skipped"
grep -q 'SKIPPED: no phone line yet' <<< "$out" || fail "the skip was not reported"

# What the script relies on in fly.api.toml and the workflow.
grep -q '^  release_command = "node apps/api/dist/voice-local/conversation-check.js plaschema --refusals-only"' fly.api.toml || fail "fly.api.toml does not run the model check"
grep -q 'SKIP_SCHEMA_PUSH' fly.api.toml || fail "fly.api.toml ignores SKIP_SCHEMA_PUSH"
grep -q 'LOCAL_VOICE_ORGANIZATION_SLUG = "plaschema"' fly.api.toml || fail "the test call has no agency to reach"
grep -q 'bash deploy/fly/deploy-api.sh' .github/workflows/deploy-fly.yml || fail "the workflow does not use this script"
echo "fly deploy: all checks passed"
