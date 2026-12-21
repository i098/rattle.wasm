#!/bin/bash
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

# Tests that a Rattle source crate, built for wasm64 at each of the comma-separated levels, exits
# with main's status of 42 in wasmtime. The bodies files are the crate's, then those below it.
set -eu
fixtures=$(realpath -s "$1")
wasmtime=$(realpath -s "$2")
crate=$3
levels=$4
shift 4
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
  if [ "$status" != 42 ]; then
    echo "$crate at $level: wasmtime exited $status, not 42"
    cat "$tmp/output" "$tmp/errors" >&2
    exit 1
  fi
  echo "$crate builds for wasm64 at $level and exits with 42 in wasmtime"
done
