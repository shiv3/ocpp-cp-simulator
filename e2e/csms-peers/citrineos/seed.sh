#!/usr/bin/env bash
# seed.sh <station id>: seeds the tokens and reservation 999 into the running
# CitrineOS stack of compose.yaml. Waits (bounded) for the tables the server creates.
set -euo pipefail
cp_id="${1:?usage: seed.sh <station id>}"
here="$(cd "$(dirname "$0")" && pwd)"
compose=(docker compose -f "$here/compose.yaml")
psql=("${compose[@]}" exec -T ocpp-db psql -U citrine -d citrine -v ON_ERROR_STOP=1 -v "cp=$cp_id")

for _ in $(seq 1 60); do
  if "${psql[@]}" -tAc "SELECT to_regclass('\"Authorizations\"') IS NOT NULL AND to_regclass('\"Reservations\"') IS NOT NULL AND EXISTS (SELECT 1 FROM \"Tenants\" WHERE id = 1)" 2>/dev/null | grep -q '^t$'; then
    "${psql[@]}" < "$here/seed.sql"
    echo "seeded: 4 tokens, EVSE 1 and reservation 999 for $cp_id"
    exit 0
  fi
  sleep 2
done
echo "::error::the CitrineOS tables or the default tenant did not appear in 2 minutes"
exit 1
