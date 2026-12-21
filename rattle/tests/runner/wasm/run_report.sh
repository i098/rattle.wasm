#!/bin/bash
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

# Tests that a Rattle source crate, built for wasm64 at each of the comma-separated levels, panics
# in wasmtime: it traps on `unreachable`, and its standard error starts with the panic's line.
# The bodies files are the crate's, then those below it.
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
  if [ "$status" != 134 ] || ! grep -qF 'wasm `unreachable` instruction executed' "$tmp/errors"; then
    echo "$crate at $level: wasmtime exited $status, not 134 for an unreachable trap"
    cat "$tmp/output" "$tmp/errors" >&2
    exit 1
  fi
  if [ "$(head -n 1 "$tmp/errors")" != "$expected" ] || [ -s "$tmp/output" ]; then
    echo "$crate at $level: standard error does not start with: $expected"
    cat "$tmp/output" "$tmp/errors" >&2
    exit 1
  fi
  echo "$crate panics at $level with its message on standard error"
done
