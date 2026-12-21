// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

#![targets("x86_64-linux", "wasm64-wasi")]

fn main() {
    let _ = (u128::MAX / 2 + 1).strict_sub_signed(i128::MIN);
}
