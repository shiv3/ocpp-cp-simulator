#!/usr/bin/env bash
# bun-test-shard.sh INDEX COUNT [BUN TEST ARGS...] -- runs one CI shard of the
# `test:bun` suite. The suite is every tracked *.bun.test.ts(x) file (what
# `bun test bun.test` matches). scripts/bun-test-shards.ts deals the files into
# COUNT shards by their known run time, slowest first, so no shard gets the
# slow files together; each file is in exactly one shard and a shard is the
# same set on every run of one commit.
# --isolate, as in `test:bun`: each file gets a fresh global and module
# registry, so the in-process state one file leaves behind cannot slow down or
# break the next (#803). Files on disk, ports and child processes are not
# isolated; tests still clean those up.
set -euo pipefail
index="${1:?usage: bun-test-shard.sh INDEX COUNT [ARGS...]}"
count="${2:?usage: bun-test-shard.sh INDEX COUNT [ARGS...]}"
shift 2
mapfile -t files < <(bun "$(dirname "$0")/bun-test-shards.ts" "$index" "$count")
[ "${#files[@]}" -gt 0 ] || { echo "shard $index/$count has no files" >&2; exit 1; }
echo "shard $index/$count: ${#files[@]} files"
exec bun test --isolate "$@" "${files[@]}"
