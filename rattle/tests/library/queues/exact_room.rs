// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

//! `reserve_exact` doesn't double a heap.

#![targets("x86_64-linux", "wasm64-wasi")]

use std::collections::BinaryHeap;

fn main() {
    let mut heap = BinaryHeap::from(vec![1u32; 100]);
    heap.reserve_exact(1);
    println!("{}", heap.capacity());
}
