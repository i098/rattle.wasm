// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
#![targets("x86_64-linux", "wasm64-wasi")] // Line 3, so that `line!()` gives what columns.stdout expects.
macro_rules! here {
    () => { column!() };
}

fn main() {
    let column = column!();
    println!("{} {}", column, column!());
    println!("é→ {}", here!());
    let ("é", wide) = ("é", std::column!()) else { return };
    println!("{wide} {}", line!());
    println!(
        "{}",
            ::core::column!()
    );
}
