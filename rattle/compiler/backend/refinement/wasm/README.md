# WebAssembly machine model and refinement statement

This library models the wasm64 (memory64) machine that the wasm64-wasi backend emits, and states
what the backend must satisfy against an MIR program, in the same style as `refinement/behavior`
and the x86-64 and Linux layers.

## What is in the library

- `Values`: i32, i64, f32 and f64 bit patterns; wrapped integer arithmetic, comparisons, shifts
  and the i64 bit-count operations.
- `Memory`: linear memory64 as pages of 64 KiB, little-endian loads and stores, fill, copy and
  grow. The address type of every memory instruction is i64. `f32` and `f64` loads and stores
  move the format's whole bit pattern.
- `Syntax`: the structured instructions, functions, modules, traps, outcomes, WASI host calls
  and the external events `wrote` (an fd_write's four operands and the bytes its iovecs held)
  and `proc_exit_event`. The modeled host calls use
  the WASI preview 1 signatures from `library/std/src/os/wasi.rt`: `i32` pointers even on
  wasm64, an `i32` errno return, and no return for `proc_exit`.
- `Encoding`: the binary form of the modeled instructions. `uleb` and `sleb` are LEB128 with
  no padding, `Encodes bytes instr` and `EncodesCode bytes code` relate an instruction or a list
  of them to its bytes, and nested blocks, loops and if/else end with `0x0b`.
- `Machine`: deterministic small-step execution with locals, operand stack, call/block/loop/if
  frames, globals, events and an outcome. `run_for` evaluates a concrete module for a given
  number of steps, and `Run` is the time-indexed sequence of states. `step_host` pops each
  host call's declared parameters before pushing its result; `fd_write(fd, iovs, iovs_len,
  nwritten)` reads the iovec array, writes the byte count to `nwritten`, records `wrote` with
  its operands and bytes, and pushes errno 0.
- `Refinement`: `IsCompiledFrom source m` states that `source` was compiled for `wasm64` with
  `wasi_calls` as its system calls, that
  its `main` has the expected signature, and that `m` is executable for it. `RunsAs` requires
  every snapshot of a wasm run to be matched by some MIR run (`is_explained`), and every run to
  be allowed by one fair MIR run (`is_allowed`), using `RattleBehavior.Behavior`'s status,
  trace and fairness vocabulary. Traps map to `panicked`, `overflowed` or `crashed`; normal
  returns and `proc_exit` map to `exited`. Observed events must be a subset of the MIR system
  calls the run shows. `RequestOf` reads each event as the request `wasi_calls` makes for the
  same operands: an `fd_write` shows its four operands and sends no bytes.
- `SystemCalls`: `wasi_calls`, the WASI preview 1 system call table that a wasm64-wasi
  program's `system_calls` is, as `linux_calls` is for Linux. It lists the 47 `wasi::` names
  that `library/std/src/os/wasi.rt` declares and the backend's `wasi.rt` lowers, with the same
  `i32` and `i64` parameters, and `report` for a panic's message. A call's operands show as its
  arguments; `i64` ones wrap to 64 bits. Only `wasi::proc_exit` exits. Every other call returns
  a WASI errno below 2^16, or for `wasi::thread_spawn` a thread id or a negative errno, and may
  always refuse with ENOSYS (52). `report` sends its message as one buffer.
- `Binary`: a module's sections as bytes. `Binary` holds each section's contents, with function
  bodies still as bytes, and `binary_bytes` writes them in the order the format requires, as the
  backend's `module.rt` does.
- `Decoding`: reads bytes back. `read_binary` reads a `Binary`. `decode` reads a `Module`: it reads
  each body's instructions, maps calls to a modeled host import to `host` and other calls past
  the imports, and takes `start` from the `_start` export. It gives `none` for an import outside
  the ten modeled host calls, a module with no `_start` export, or an instruction that `Syntax`
  does not model, such as `call_indirect`.
- `Proofs/Decoding`: `read_binary-binary_bytes`, that `read_binary` reads back each `Binary`
  whose counts and sizes fit a u64.
- `Proofs/Encoding`: the steps of LEB128 that a loop writing one byte at a time needs, and
  the bit identities that connect the backend's masks and shifts to them.
- `Proofs/Values`, `Proofs/Memory`, `Proofs/Machine`: proved properties of the model (wrapped
  values stay in range, stores read back, unrelated bytes stay put, a state has one
  next state, halted and trapped states stay put, and the start state carries the start
  function's code, empty stack and zeroed locals).
- `Execution`: `Executes m instrs s t`, which says that running `instrs` from `s` reaches `t`
  whatever code follows, with one lemma per instruction the backend's lowerings emit and the
  lemmas that chain them.
- `Matching`: `Matches`, how a MIR state (locals and memory) matches a RattleWasm state. Each
  scalar MIR local has a home in linear memory at a fixed offset from the frame pointer, which a
  wasm local holds and global 0 (the stack pointer) equals. The home's low bytes hold the i64
  that the value lives in. MIR blocks keep their addresses and bytes, and no block reaches into
  a home. A store into a home matches the MIR state with that local updated.
- `Simulation`: the code that the backend's lowerings emit steps a matching state to a matching
  state: a frame address, a scalar local's load and store, a scalar assignment around any
  rvalue code that pushes the MIR value, wrapping add, subtract and multiply and `==` on two
  64-bit integer locals, and the whole statement `target = left + right` with wrapping add.
- `Words`: facts on i64 words that the lowerings below rest on: compares, divisions, masks and
  sign extensions on the i64 of an integer, the sign tests and range tests of overflow checks,
  and the clamps of saturating results.
- `Lowerings`: the code that the backend's integer lowerings emit, from operands in wasm locals,
  pushes the i64 of MIR's value and does not trap wherever MIR defines it: the six comparisons,
  canonicalizing an i64 to a narrow or signed type, strict `/` and `%` with their zero and
  `MIN / -1` checks, wrapping `/` and `%`, strict `+`, `-` and `*` with their range, carry, sign
  and product checks at every width up to 64 bits, and saturating `+` and `-` at every width up to
  64 bits and `*` below 64 bits.
- `Examples`: executable tests that concrete modules step to expected outcomes, events and
  traps, including arithmetic, division by zero, memory load/store, block branches, if/else,
  loops with br_if, calls, fd_write iovecs and nwritten, placeholder WASI stack effects,
  memory64 addresses above 4 GiB, signed extension, stack order across calls and stack
  restoration at block exit.

## What is not proved yet

This library provides the checked model and the stated refinement obligation. It does not prove
that the wasm64-wasi backend satisfies `IsCompiledFrom`:

- `Simulation` and `Lowerings` prove only the lowerings above. Saturating `*` on 64-bit
  integers, which needs an `if` with a result, floats, wide integers, places through pointers,
  calls and returns, and terminators have no simulation lemma yet. `Lowerings` states its own
  instruction lists, which follow `codegen/arith.rt`; no proof yet ties them to that file.
- Wrapping `i64::MIN / -1` traps in the code the backend emits, while MIR defines it, so the
  lemma for wrapping division holds only where the quotient fits an i64.
- There is no proof of `RunsAs` or `IsCompiledFrom` for the code generator in
  `compiler/backend/codegen/wasm64`. The generator states the bytes its byte writer, its
  small instruction helpers and its module section writers emit, but not yet what each MIR
  lowering emits. `compile_program`'s bytes are the `binary_bytes` of a `Binary`, but no proof
  shows that this `Binary` has `Fits`, so `read_binary-binary_bytes` does not yet apply to them.
- `decode` does not yet decode the instructions the backend emits for data segments
  (`memory.init`, `data.drop`) or tables (`call_indirect`), since `Syntax` has no such
  instructions. Of the twelve modules that the backend's tests write, `read_binary` reads all
  twelve and every function body decodes. `decode` gives a `Module` for the one module with a
  `_start` export; the other eleven are library modules, which export their functions by name
  and have no entry point.
- The model covers a subset of Wasm that the backend can emit. Data segments and memory.init,
  tables and call_indirect, threads, SIMD instructions, signed integer
  operations and some control instructions such as br_table are not modeled. Block, loop and
  if frames have no result arity: values leave them through locals or memory, not the stack.
- `step_host` models only `proc_exit` and `fd_write`. The other modeled WASI calls pop their
  declared parameters and return ENOSYS (52); `thread_spawn` returns its signed negative errno
  (-52). Calls outside the ten modeled names are not in the syntax yet. `fd_write` traps on an
  out-of-bounds iovec or `nwritten` pointer instead of returning EFAULT, and does not model
  descriptor errors or partial writes.
- `wasi_calls` sees each guest pointer as a number, since `wasi.rt` passes pointers to the
  host as `u32`. So the table loads no buffer: a `wasi::fd_write` request shows the descriptor,
  the iovec address, the count and the `nwritten` address but not the bytes, and no call says
  what it may write into memory. `RequestOf` shows the same request, so `MirExplains` matches an
  `fd_write` event (`Proofs/SystemCalls`' `fd_write_matches_its_event`), but neither says which
  bytes were written: that needs the raw calls to take pointers.
- `//compiler/backend/codegen/wasm64:wasm64_backend_test` proves the backend's own contracts:
  no overflow, no lossy cast and no out-of-bounds index, for every input. No Rattle proof crate
  mounts this library yet, so no `theorem_test` proves `RunsAs` or `IsCompiledFrom` for wasm.

Once the backend has specs and proofs, a Rattle proof crate can mount `RattleWasm` and connect
the refinement result to `RattleBehavior.Allows` and `RattleBehavior.MayReach`.

## Checking

```
antt check src        # in this directory
bazel test //compiler/backend/refinement/wasm:wasm_test
```
