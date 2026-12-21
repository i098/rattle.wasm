// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

#![targets("x86_64-linux", "wasm64-wasi")]

fn main() {
    let _ = (i16::MIN + 1).strict_add_unsigned(u16::MAX);
}
