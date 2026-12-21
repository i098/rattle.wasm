# Building for wasm64-wasi

`wasm_build::module` builds a program for wasm64-wasi at a `Level`, and gives the linked module. No theorem covers it.
`//compiler/cli/wasm:rattle_wasm` calls it, as the link step of a `rattle_binary` built with `--//bazel:target=wasm64-wasi`.

| Level | MIR stages | Then |
|---|---|---|
| `Baseline` | Prune, as `Config::baseline` | The specializer, which inlines nothing, then prune again, then the wasm64 generator |
| `Dev` | Prune, as `Config::baseline` | The specializer, then prune again, then the wasm64 generator |
| `O3` | The passes and the MIR optimizer of `Config::o3(Scope::WholeProgram)`, with optimizer inlining off | The same as baseline |

## Big ideas

- **The MIR stages are the backend's own.** `backend::mir_of` runs the passes and the optimizer that a `Config` picks, and gives up as `backend::build` does. A level means the same as for x86-64, except that `O3` inlines nothing, in the MIR optimizer or in the specializer: wasmtime refuses a function body over 7,654,321 bytes, and inlining the scalar float functions into the SIMD float checks of `simd/floats` and `simd/faithful` makes bodies larger than that.
- **No stackifier is needed.** MIR control flow is already structured, as blocks, loops and exits, and the wasm64 generator maps those to wasm's `block`, `loop` and `br`.
- **The specializer runs on the whole program at once.** The wasm64 generator has no code for a call with generic arguments. So each level writes a copy of each generic function for the types that it is called with, as an x86-64 dev build does. Before that, `src/wrappers.rt` moves a generic call out of a function with a `WithWitness` statement into a generated non-generic function, and rewrites a self-call that wraps the first parameter in a one-field tuple back to the same parameter, so the specializer can make the copy.
- **A function pointer names a copy.** The specializer also buys a copy of each generic function that a function pointer or a `dyn` table names at known types. Nothing calls that copy by its id, so pruning keeps each copy that a kept function or one of its tables points to, and the wasm64 generator finds the copy by the function and its types.
- **One object holds every function.** A failure names the function that the wasm64 generator refused, or the function without MIR that a call names.

## Limits

- A program that starts a thread needs the wasi-threads exports, which `module` doesn't add.
- A function without MIR, such as an `asm fn`, has no wasm64 code.
- The wasm64 generator refuses what its README lists, such as masked loads of vectors.

## Tests

Each test builds a program at baseline, dev and O3, and runs each module in wasmtime, which must exit with 42. A program that panics must trap, and its standard error must start with the panic's message. A program whose 128-bit multiply overflows, or that divides by zero, must trap and print nothing.

| Test | The program |
|---|---|
| `//tests/runner/wasm:wasm_source_test` | Has no generic function |
| `//tests/runner/wasm:wasm_generic_test` | Calls a generic function |
| `//tests/runner/wasm:wasm_calls_test` | Makes a million calls |
| `//tests/runner/wasm:wasm_statics_test` | Reads statics |
| `//tests/runner/wasm:wasm_arith_test` | Does saturating, two-result and 128-bit arithmetic |
| `//tests/runner/wasm:wasm_types_test` | Compares `TypeId`s |
| `//tests/runner/wasm:wasm_pointers_test` | Calls functions and copies of generic functions through pointers |
| `//tests/runner/wasm:wasm_dyns_test` | Calls methods through `dyn` tables, and drops and frees boxes through them |
| `//tests/runner/wasm:wasm_vectors_test` | Works on vectors a lane at a time: arithmetic, masks, reductions and moved lanes |
| `//tests/runner/wasm:wasm_report_test` | Panics, and prints its message to standard error |
| `//tests/runner/wasm:wasm_scalars_test` | Multiplies and divides 128-bit integers, passes 128-bit constants to a function, rounds floats to whole numbers and casts floats to integers |
| `//tests/runner/wasm:wasm_carry_test` | Traps when a 128-bit multiply overflows only through a carry |
| `//tests/runner/wasm:wasm_signed_test` | Traps when a signed 128-bit multiply overflows only in its top bit |
| `//tests/runner/wasm:wasm_divide_zero_test` | Traps when it divides a 128-bit integer by zero |
| `//tests/runner/wasm:wasm_divide_min_test` | Traps when it divides the least `i128` by -1 |
