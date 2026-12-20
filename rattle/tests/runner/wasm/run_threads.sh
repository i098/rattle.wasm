#!/bin/bash
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

# Tests that a wasm64 harness that spawns a wasi-threads thread runs under the pinned wasmtime.
set -eu
fixtures=$(realpath -s "$1")
wasmtime=$(realpath -s "$2")
runner=$(realpath -s "$3")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"$fixtures" "$tmp"
export WASMTIME="$wasmtime"

printf '1 threads\n' > "$tmp/threads.tests"
status=0
bash "$runner" "$tmp/threads.wasm" "$tmp/threads.wasm" "$tmp/threads.tests" 10 \
  > "$tmp/threads.report" 2> "$tmp/threads.errors" || status=$?
if [ "$status" != 0 ]; then
  echo "threads: runner exited $status, not 0"
  cat "$tmp/threads.report" "$tmp/threads.errors" >&2
  exit 1
fi
expected=$'ok      threads\n1 passed, 0 failed'
if ! diff -u <(printf '%s\n' "$expected") "$tmp/threads.report"; then
  cat "$tmp/threads.errors" >&2
  exit 1
fi
echo "the wasm test runner runs a wasm64 wasi-threads test"
