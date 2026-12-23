#!/usr/bin/env bash
# start-csms.sh <name> [serve flags...]
# Starts the e2e CSMS in its `serve` mode (e2e/.bin/gocpp-csms, built from the pin in
# e2e/suite/gocpp-csms.version by e2e/support/buildCsms.ts) on free loopback ports and
# publishes where it listens through GITHUB_ENV:
#   CSMS_<NAME>_WS   the OCPP URL to give the action as ws-url
#   CSMS_<NAME>_CMD  the control API's /command URL, which the profile's hook posts to
# The process keeps running after this script returns.
#
# The tokens of e2e/suite/profile.yaml (id_tokens: invalid, expired, blocked) are given
# their statuses with --id-token-statuses, read from the profile so the two cannot drift
# apart; the valid token stays Accepted. A caller that wants the CSMS to accept every
# token (a case that must fail) appends --id-token-statuses= (the last flag wins).
set -euo pipefail
name="$1"
shift
profile="${E2E_SUITE_PROFILE:-e2e/suite/profile.yaml}"
token() {
  awk -v key="$1" '
    /^id_tokens:/ { in_block = 1; next }
    in_block && /^[^ ]/ { in_block = 0 }
    in_block && $1 == key ":" { print $2; exit }
  ' "$profile"
}
statuses=""
for pair in invalid:Invalid expired:Expired blocked:Blocked; do
  value="$(token "${pair%%:*}")"
  if [ -z "$value" ]; then
    echo "::error::$profile has no id_tokens.${pair%%:*}"
    exit 1
  fi
  statuses="${statuses:+$statuses,}$value=${pair##*:}"
done
out="$RUNNER_TEMP/csms-$name.out"
err="$RUNNER_TEMP/csms-$name.err"
setsid nohup e2e/.bin/gocpp-csms serve --ocpp-addr 127.0.0.1:0 --control-addr 127.0.0.1:0 --announce --id-token-statuses "$statuses" "$@" > "$out" 2> "$err" < /dev/null &
ports=""
for _ in $(seq 1 30); do
  ports="$(sed -n 's/^E2E_CSMS_PORTS //p' "$out" 2> /dev/null | head -n 1)"
  [ -n "$ports" ] && break
  sleep 1
done
if [ -z "$ports" ]; then
  echo "::error::the CSMS did not announce its ports"
  cat "$err"
  exit 1
fi
ocpp="$(jq -r .ocpp <<< "$ports")"
http="$(jq -r .http <<< "$ports")"
ok=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$http/healthz" > /dev/null; then ok=1; break; fi
  sleep 1
done
if [ "$ok" != 1 ]; then
  echo "::error::the CSMS is not healthy on port $http"
  cat "$err"
  exit 1
fi
upper="$(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')"
{
  echo "CSMS_${upper}_WS=ws://127.0.0.1:$ocpp/ocpp"
  echo "CSMS_${upper}_CMD=http://127.0.0.1:$http/command"
} >> "$GITHUB_ENV"
echo "CSMS $name: ocpp $ocpp, control $http"
