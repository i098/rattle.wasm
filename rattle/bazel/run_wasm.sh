#!/bin/bash
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

# The launcher of a wasm64 program: it runs the module under wasmtime as if it were the native program.
# The rules write the runfiles paths of the runtime and the module in place of the two names below.
#
# The program sees the working directory as its first preopened directory, which WASI calls take for the
# working one, and the whole file system as `/`.
# wasmtime reports a trap with status 134, and this gives the status of the signal that the native program
# would die of: a panic runs `unreachable`, as a native one raises SIGILL (132), and any other trap, such as
# an out-of-bounds access or an exhausted stack, is SIGTRAP (133). Threads need `-S threads=y` and
# `-W shared-memory=y`, which the pinned wasmtime 46.0.3 is the last to have.
set -u
runfiles=${RUNFILES_DIR:-${TEST_SRCDIR:-$0.runfiles}}
wasmtime=$runfiles/%wasmtime%
module=$runfiles/%module%

# Wasm frames share the native stack, so they get half of what `ulimit -s` allows.
stack=()
limit=$(ulimit -s)
[[ $limit =~ ^[0-9]+$ ]] && stack=(-W max-wasm-stack=$((limit * 512)))

# A test's limit on address space, in KiB, is the most that the linear memory may grow to, as one on
# wasmtime would leave wasmtime itself without room. `memory.grow` past it gives -1, as `mmap` gives ENOMEM.
memory=()
[[ ${RATTLE_MEMORY_KIB-} =~ ^[0-9]+$ ]] && memory=(-W max-memory-size=$((RATTLE_MEMORY_KIB * 1024)))
unset RATTLE_MEMORY_KIB

errors=$(mktemp)
trap 'rm -f "$errors"' EXIT
status=0
"$wasmtime" run -S threads=y -S inherit-env=y -W shared-memory=y "${stack[@]}" "${memory[@]}" --dir . --dir /::/ \
  "$module" "$@" 2> "$errors" || status=$?
cat "$errors" >&2
if [ $status = 134 ]; then
  if grep -qF 'wasm trap: wasm `unreachable` instruction executed' "$errors"; then
    status=132
  elif grep -qF 'wasm trap:' "$errors"; then
    status=133
  fi
fi
exit $status
