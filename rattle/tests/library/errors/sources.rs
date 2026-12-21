// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

#![targets("x86_64-linux", "wasm64-wasi")]

use std::error::Error;
use std::ffi::CString;

fn main() {
    let error = CString::new(vec![b'a', 0xff]).unwrap().into_string().unwrap_err();
    println!("{error}: {}", error.source().unwrap());
}
