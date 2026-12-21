// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

#![targets("x86_64-linux", "wasm64-wasi")]

fn main() {
    let _ = 0u64.strict_add_signed(-1);
}
