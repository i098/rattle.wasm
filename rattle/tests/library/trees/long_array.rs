// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

//! A set is made from an array that takes an eighth of the stack.

#![targets("x86_64-linux", "wasm64-wasi")]

use std::collections::BTreeSet;
use std::hint::black_box;

fn main() {
    let set = BTreeSet::from(black_box([7u64; 128 * 1024]));
    assert_eq!(set.len(), 1);
}
