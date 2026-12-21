# Building for wasm64-wasi

`wasm_build::module` builds a program for wasm64-wasi at a `Level`, and gives the linked module. No theorem covers it.

| Level | MIR stages | Then |
|---|---|---|
| `Baseline` | Prune, as `Config::baseline` | The wasm64 generator |
| `Dev` | Prune, as `Config::baseline` | The specializer, then prune again, then the wasm64 generator |
| `O3` | The passes and the MIR optimizer of `Config::o3(Scope::WholeProgram)` | The same as dev |

## Big ideas

- **The MIR stages are the backend's own.** `backend::mir_of` runs the passes and the optimizer that a `Config` picks, and gives up as `backend::build` does. So a level means the same as for x86-64.
- **No stackifier is needed.** MIR control flow is already structured, as blocks, loops and exits, and the wasm64 generator maps those to wasm's `block`, `loop` and `br`.
- **The specializer runs on the whole program at once.** The wasm64 generator has no code for a call with generic arguments. So dev and O3 write a copy of each generic function for the types that it is called with, as an x86-64 dev build does.
- **One object holds every function.** A failure names the function that the wasm64 generator refused, or the function without MIR that a call names.

## Limits

- A program that starts a thread needs the wasi-threads exports, which `module` doesn't add.
- A function without MIR, such as an `asm fn`, has no wasm64 code.
- The wasm64 generator refuses what its README lists, such as vectors and fn pointers.
- The driver doesn't call `module` yet.

## Tests

`//tests/runner/wasm:wasm_source_test` builds a program at each level, and `//tests/runner/wasm:wasm_generic_test` builds one that calls a generic function at dev and O3. Each module runs in wasmtime and exits with 42.
