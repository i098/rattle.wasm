#!/bin/bash
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

# Tests that a Rattle source crate, built for wasm64 at each of the comma-separated levels, traps in
# wasmtime with the given trap, and prints nothing. The bodies files are the crate's, then those below it.
set -eu
fixtures=$(realpath -s "$1")
wasmtime=$(realpath -s "$2")
crate=$3
levels=$4
expected=$5
shift 5
bodies=()
for file in "$@"; do
  bodies+=("$(realpath -s "$file")")
done
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for level in ${levels//,/ }; do
  "$fixtures" "$tmp" "$crate" "$level" "${bodies[@]}"
  status=0
  "$wasmtime" run "$tmp/source.wasm" > "$tmp/output" 2> "$tmp/errors" || status=$?
  # wasmtime exits with 134 on any trap, and names the trap on standard error.
  if [ "$status" != 134 ] || ! grep -qF "$expected" "$tmp/errors" || [ -s "$tmp/output" ]; then
    echo "$crate at $level: wasmtime exited $status, not 134 for a trap of: $expected"
    cat "$tmp/output" "$tmp/errors" >&2
    exit 1
  fi
  echo "$crate traps at $level with: $expected"
done
