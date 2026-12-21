#!/usr/bin/env bash
# start-csms.sh <ocpp> <name>
# Starts the pinned e2e CSMS (e2e/.bin/gocpp-csms, built by e2e/support/buildCsms.ts)
# for one OCPP version, on free loopback ports, and publishes where it listens:
#   CSMS_<NAME>_WS   the OCPP URL to give the action as ws-url
#   CSMS_<NAME>_CMD  the control API's /command URL, which the profile's hook posts to
# through GITHUB_ENV. The process keeps running after this script returns.
set -euo pipefail
ver="$1"
name="$2"
out="$RUNNER_TEMP/csms-$name.out"
err="$RUNNER_TEMP/csms-$name.err"
setsid nohup e2e/.bin/gocpp-csms --version "$ver" > "$out" 2> "$err" < /dev/null &
ports=""
for _ in $(seq 1 30); do
  ports="$(sed -n 's/^E2E_CSMS_PORTS //p' "$out" 2> /dev/null | head -n 1)"
  [ -n "$ports" ] && break
  sleep 1
done
if [ -z "$ports" ]; then
  echo "::error::the CSMS ($ver) did not announce its ports"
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
  echo "::error::the CSMS ($ver) is not healthy on port $http"
  cat "$err"
  exit 1
fi
upper="$(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')"
{
  echo "CSMS_${upper}_WS=ws://127.0.0.1:$ocpp/ocpp"
  echo "CSMS_${upper}_CMD=http://127.0.0.1:$http/command"
} >> "$GITHUB_ENV"
echo "CSMS $ver: ocpp $ocpp, control $http"
