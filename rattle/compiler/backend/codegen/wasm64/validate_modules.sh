#!/bin/bash
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

# validate_modules.sh TESTS WASMTIME: runs the unit tests, which keep each module they make in
# `$WASM64_MODULES`, and has wasmtime compile each one. Compiling validates the whole module, so a
# value of one wasm type in a local of another is refused here, where a byte-level assertion in a
# test would not see it. The tests' own pass or fail is `wasm64_backend_tests_run`'s to report.
set -eu
tests=$(realpath -s "$1")
wasmtime=$(realpath -s "$2")
modules=$(mktemp -d)
trap 'rm -rf "$modules"' EXIT

WASM64_MODULES=$modules "$tests" > /dev/null 2>&1 || true

count=0 failed=0
for module in "$modules"/*.wasm; do
  [ -e "$module" ] || break
  count=$((count + 1))
  if ! "$wasmtime" compile -W memory64=y,threads=y,shared-memory=y -o /dev/null "$module" 2> "$module.errors"; then
    echo "FAILED  $(basename "$module"): $(head -c 2000 "$module.errors")"
    failed=$((failed + 1))
  fi
done

# No module at all means the tests did not run, not that every module is valid.
[ $count -gt 0 ] || { echo "the tests kept no module"; exit 1; }
echo "$((count - failed)) of $count modules are valid"
[ $failed = 0 ]
