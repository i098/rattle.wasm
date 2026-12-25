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
  and `proc_exit_event`. `HostCall` names nine WASI calls and `thread_spawn`, and `other_call`
  stands for each other call the backend imports, by its parameter types. The host calls use
  the WASI preview 1 signatures from `library/std/src/os/wasi.rt`: `i32` pointers even on
  wasm64, an `i32` errno return, and no return for `proc_exit`.
- `Encoding`: the binary form of the modeled instructions. `uleb` and `sleb` are LEB128 with
  no padding, `Encodes bytes instr` and `EncodesCode bytes code` relate an instruction or a list
  of them to its bytes, and nested blocks, loops and if/else end with `0x0b`.
- `Machine`: deterministic small-step execution with locals, operand stack, call/block/loop/if
  frames, globals, events, passive data segments and an outcome. A `Module` also holds the
  function types and table 0, slot by slot. `memory.init` copies part of a data segment to
  memory and traps if the range is outside the segment or memory; `data.drop` empties a
  segment. `call_indirect` reads its slot as an i32 and calls the function there as `call`
  does; an empty slot, a slot past the table or a function of another type traps with
  `trap_indirect_call`, which maps to `crashed`. `run_for` evaluates a concrete module for a given
  number of steps, and `Run` is the time-indexed sequence of states. `step_host` pops each
  host call's declared parameters before pushing its result; `fd_write(fd, iovs, iovs_len,
  nwritten)` reads the iovec array, writes the byte count to `nwritten`, records `wrote` with
  its operands and bytes, and pushes errno 0.
- Atomics: `atomic op lane offset` is each 0xfe load, store, read-modify-write (add, sub, and,
  or, xor, xchg) and cmpxchg, in its i32, i64 and zero-extended narrow forms;
  `atomic_notify`, `atomic_wait32` and `atomic_fence` are the others the backend emits. The
  model runs one thread, so an atomic access is a plain access that also traps with
  `trap_unaligned_atomic` (mapped to `crashed`) at an address that is not a multiple of its
  width. `notify` wakes none; `wait32` gives 1 when the word differs, 2 when a time-out is
  given, and with no time-out stays at the instruction for ever.
- `Refinement`: `IsCompiledFrom source m` states that `source` was compiled for `wasm64` with
  `wasi_calls` as its system calls, that
  its `main` has the expected signature, and that `m` is executable for it. `RunsAs` requires
  every snapshot of a wasm run to be matched by some MIR run (`is_explained`), and every run to
  be allowed by one fair MIR run (`is_allowed`), using `RattleBehavior.Behavior`'s status,
  trace and fairness vocabulary. Traps map to `panicked`, `overflowed` or `crashed`; normal
  returns and `proc_exit` map to `exited`. Observed events must be a subset of the MIR system
  calls the run shows; a `proc_exit` event is matched by the exit status, since MIR's
  `Shows.has_exited` leaves the final exit request out of its shown trace. `RequestOf` reads
  each event as the request `wasi_calls` makes for the same operands: an `fd_write` shows its
  four operands and sends no bytes.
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
  each body's instructions, maps calls to a host import to `host` and other calls past
  the imports, and takes `start` from the `_start` export. It also reads `memory.init`, `data.drop` and
  `call_indirect`, the types, the passive data segment, and the table with the element
  segment's functions from slot 1 on. `host_of` maps each of the 47 imports in the backend's
  `wasi.rt` table (`wasi_imports` and `wasi`'s `thread-spawn`). It gives `none` for any other
  import, a module with no `_start` export, a table that holds a host import or is too
  small for its elements, or an instruction that `Syntax` does not model.
- `Proofs/Decoding`: `read_binary-binary_bytes`, that `read_binary` reads back each `Binary`
  whose counts and sizes fit a u64, and `decode-binary_bytes`, that `decode` then gives its
  `module_of`. `small-fits` gives that `Fits` from what a writer knows: that all the bytes are
  fewer than 2^64, and `Values`, that each number in the `Binary` is below 2^64.
- `Proofs/Code`: `code-reads`, that `read_code` reads back each code that `EncodesCode` writes,
  atomics included,
  up to the end byte after it, with fuel twice its length. It needs each LEB128 number below
  2^64, an opcode for each load and store width, and a callee for each `call` index.
- `Proofs/Modules`: `module_of-some`, that `module_of` gives a module for a `Binary` with
  `Decodes`: each function import is a modeled host call, each body is encoded code and then
  `end`, `_start` names a defined function, and the table holds the element segment.
  `decode-some` joins it to `decode-binary_bytes`.
- `Proofs/Encoding`: the steps of LEB128 that a loop writing one byte at a time needs, and
  the bit identities that connect the backend's masks and shifts to them.
- `Proofs/Values`, `Proofs/Memory`, `Proofs/Machine`: proved properties of the model (wrapped
  values stay in range, stores read back, unrelated bytes stay put, a state has one
  next state, halted and trapped states stay put, and the start state carries the start
  function's code, empty stack and zeroed locals).
- `Proofs/RuntimeCalls`: `_start`'s tail and runtime call events against MIR. `start_calls_main`
  runs a module's `_start` whose body is `call main; i32.wrap_i64; call proc_exit`, given
  `main`'s `ReturnsUnder` run: it yields `some (exited (wrap32 word))` and a trace ending in
  `proc_exit_event (wrap32 word)`. `i32_wrap_step` and `proc_exit_step` are the two single
  instruction steps; `wrap32-mod-256` and `start_status_of_word` show the exit status is the
  returned word modulo 256. `wrote_event_matches_row`, `proc_exit_event_matches_row` and
  `fd_write_step` tie the `fd_write` and `proc_exit` events to their `wasi_calls` rows and
  requests; `map_refused_not_shown` shows MIR's allocator refusals add no shown event, and
  `RuntimeOps`' `host_args_sizes_get_step`, `host_args_get_step`, `host_environ_sizes_get_step`
  and `host_environ_get_step` show the runtime's argument-prep WASI calls pop their two i32
  parameters, push ENOSYS and leave the state otherwise unchanged.
  `matched_events_exited`, `mir_explains_at_exit` and `mir_explains_unchanged` build
  `MirExplains` for an exit or non-exit snapshot from those facts.
- `Execution`: `Executes m instrs s t`, which says that running `instrs` from `s` reaches `t`
  whatever code follows, with one lemma per instruction the backend's lowerings emit and the
  lemmas that chain them.
- `Matching`: `Matches`, how a MIR state (locals and memory) matches a RattleWasm state. Each
  scalar MIR local has a home in linear memory at a fixed offset from the frame pointer, which a
  wasm local holds and global 0 (the stack pointer) equals. The home's low bytes hold the i64
  that the value lives in. MIR blocks keep their addresses and bytes, and no block reaches into
  a home. A store into a home matches the MIR state with that local updated. A strict float
  value's IEEE bits have a home of its format's width.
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
  `MIN / -1` checks, wrapping `/` and `%` with `MIN / -1` giving `MIN`, strict `+`, `-` and `*`
  with their range, carry, sign and product checks at every width up to 64 bits, and saturating
  `+`, `-` and `*` at every width up to 64 bits. A 64-bit saturating `*` tests its product with
  an `if` with an i32 result, so it divides only where `b` is not 0 and the product is not
  `MIN * -1`.
- `IntOps`, `Counts` and `Swaps`: the other scalar integer lowerings at every width up to 64
  bits, on the operand's i64: `!x`, `-x` with its overflow trap, wrapping, strict and saturating `abs`, `min` and
  `max`, bitwise `&`, `|` and `^`, wrapping and strict shifts, 64-bit and narrow rotates (a
  narrow operand is first copied across the i64), `count_ones`, `leading_zeros` and
  `trailing_zeros` (`i64.popcnt`, `i64.clz` and `i64.ctz` on the masked operand), and
  `swap_bytes` and `reverse_bits` (a shift to the top of the i64, the masked shift steps and a
  rotate by 32). Each pushes the i64 of MIR's value. The counting and bit-group lemmas follow
  the compiler's own in `codegen/common/words/lemmas`, which this library cannot import.
- `FloatSimulation`: strict float lowerings on `binary32` and `binary64` locals: a float local's
  load and store, add, subtract, multiply, divide, the six comparisons, square root and the four
  roundings to a whole number, and the whole statement `target = left op right`.
- `WideSimulation`: `WideMatches`, the homes of 128-bit integer locals, each in 16 bytes at its
  offset as two little-endian i64 halves, low half first. It proves `load_halves` and
  `store_halves`, the code `assign_wide_binary` emits for wrapping add and subtract (with the
  carry or borrow) and for `&`, `|` and `^`, that these give MIR's 128-bit results, and the whole
  statement `target = left + right` or `left - right` with wrapping on 128-bit locals.
- `FloatOps`: more float lowerings. Negation, absolute value and `copysign` give MIR's bits, and
  their statements step a matching state to a matching state. The casts from a float to an
  integer (truncating, and saturating with its clamps), from an integer to a float, and between
  `binary32` and `binary64` push or store MIR's value. `NanMatches` gives a home to a value that
  may be a NaN (`maybe_nan`): a known value lives as its bits, an unknown one as any NaN pattern.
  On such homes, `any_nan` add, subtract, multiply, divide, square root and the four roundings to
  a whole number simulate MIR, and so do their strict forms on `maybe_nan` operands. A cast within
  one float format emits no code and keeps the pattern, which is MIR's value. The rounding casts
  to `maybe_nan` from an integer, from a float of the same format and from a float or `maybe_nan`
  of the other format store MIR's value. The NaN check of a strict rounding cast to a `float`
  traps on a NaN's pattern and passes any other. The whole strict rounding cast from a
  `maybe_nan` to a `float`, of either format, stores MIR's value when MIR gives one, and runs to
  the out-of-bounds trap when MIR gives none.
- `TiesAway`: rounding to a whole number with ties away from zero, which wasm lacks. The backend
  computes `trunc(x) + copysign(|x - trunc(x)| >= 0.5 ? 1 : 0, x)` in f64, and an f32 by way of
  f64. `ties_away_runs` and `ties_away_runs32` run that code to the pattern of `to_whole
  ties_away` for every input pattern, NaNs and infinities included. The value lemmas under it:
  add, subtract and compare see only the value of a finite float (`add_same`, `sub_value`,
  `le_value`), `round` sees only the value of its fraction (`round_same`), and a value that the
  format holds exactly reads back from its pattern (`reread`). The whole statement, as
  `to_whole_code` writes it (`ties_away_whole`): MIR's strict rounding of a `float`
  (`strict_ties_away_assign`), its `any_nan` rounding of a `float` or a `maybe_nan`
  (`any_nan_ties_away_assign`), and its strict rounding of a `maybe_nan`, which gives what
  `any_nan` gives (`strict_nan_ties_away_assign`), each store MIR's value and leave a matching state.
- `WideMore`: more 128-bit lowerings on `WideMatches` homes. A 128-bit constant's four
  instructions store its 16 bytes; the whole bitwise statement; the six comparisons, signed and
  unsigned; strict add and subtract, which do not trap where MIR defines the result, and
  saturating add and subtract with their overflow tests and bounds; strict add and subtract of an
  input whose result does not fit, which run to the out-of-bounds trap; and the casts from a 128-bit
  integer to one of at most 64 bits, between two 128-bit types, and to 128 bits from a narrower
  integer.
- `WideArith`: 128-bit shifts, multiplication and division. Left and right shifts, signed and
  unsigned, wrapping (the count masked by 127) and strict (a trap for a count of 128 or more);
  wrapping multiplication from 64 by 64 to 128-bit products, strict multiplication where the
  product fits, saturating `u128` and `i128` multiplication, and signed `emit_wide_mul_128`'s
  wrapped product and overflow flag, the two fields of `i128` `OverflowingMul`; a 128-pass
  long division on 64-bit halves that gives the quotient and remainder, with the zero-divisor
  and `MIN / -1` checks, for wrapping and strict `/` and `%`. `u128` `OverflowingMul` has its own
  lemma for the wrapped product and the overflow flag. Strict shifts and strict multiplication
  of an input that MIR leaves undefined run to the out-of-bounds trap. A shift by a scalar count
  (`wide_shl_scalar_assign`, `wide_shr_scalar_assign`) takes the count from the operand's push,
  and `int_local_pushes` and `exec_const` give that push for a copied integer local and for a
  constant. `Execution` gains `exec_loop`, a
  loop whose body ends in `br_if 0`, and step counts for the instruction lemmas that an `if` or
  a loop body needs.
- `Control`: terminators. `unreachable` and the overflow trap (a load from the last address)
  give the exit status of a user abort and of each other abort kind; entering and leaving
  blocks and loops; `br` to a block's end or a loop's start through frames that hold no
  function frame; the condition test of `Cond` and the key test of a switch arm. It joins these
  into one step of a whole MIR `block`, one that runs to its end (`exec_block_run`) or leaves by
  `exit 0` (`exec_block_exit`), and one pass of a `loop` body that goes round again (`loop_pass`).
- `Pointers`: places through a pointer. A field or element projection adds its offset to the
  address on the stack. A scalar integer load through a pointer reads the value that MIR's
  `load_bytes` reads, and a store writes linear memory so that it matches MIR's memory after
  MIR's `store_bytes`, given that MIR's blocks do not overlap (`Disjoint`). `Matches` now also
  says that each address of a MIR block is inside linear memory, so such a load cannot trap. An
  aggregate copy through pointers (`copy_through`), `memory.copy` with the destination, source and
  size on the stack, matches MIR's load of the source's bytes and store of them at the destination,
  even where the two overlap. Each store rests on `WritesAs`, how a wasm write holds the bytes MIR
  wrote.
- `Calls`: `call` enters the callee with its arguments in order as its first locals and a
  function frame that keeps the caller's locals, stack and code; the prologue saves the stack
  pointer and moves it down by the frame size, and `aligned_prologue` also rounds it down to the
  frame alignment with the backend's mask, as `emit_prologue` does; `return` goes through the open
  blocks and loops, puts back the saved stack pointer and gives the result word to the caller; a
  result passed by a hidden address is copied there before a `return` with no word
  (`copy_result`, `return_nothing`); and the caller's match comes back when the callee kept the
  caller's homes and MIR's blocks, which holds for a callee that writes linear memory only below
  the caller's frame pointer and outside MIR's blocks (`callee_keeps`), or also inside live bytes
  of MIR's memory when the updated memory's bytes match and came from the entry memory
  (`callee_keeps_blocks`).
- `PointerValues`: float and 128-bit values through a pointer. `f32.load`/`f64.load` with the
  pointer's address on the stack pushes the pattern that MIR's load reads (`load_float`), and
  `f32.store`/`f64.store` matches MIR's store of the pattern's bytes (`store_float`). A 128-bit
  load through a pointer is a `memory.copy` from the place into the local's 16-byte home
  (`load_wide`); a store is a `memory.copy` from the home (`store_wide`) or, for a constant, the
  two i64 stores of `store_wide_constant` (`store_wide_constant_through`). Each keeps
  `WideMatches` (`wide_write_through`).
- `Frames`: call frames on the wasm stack. `FrameWrites low high` says that linear memory changed
  only in `[low, high)`; it composes, widens, and holds for a store or a `memory.copy` inside the
  range. `FrameOrBlockWrites low high base` also allows writes in live bytes of `base`, with
  `BlocksWithin` tracking that every live byte of an updated MIR memory came from `base` or
  `[low, high)` across stores, stack allocations inside the frame, and frees;
  `callee_frame_keeps_blocks` recovers the caller's match for the updated memory.
  `callee_home_below` puts every home of a callee's frame, which `aligned_prologue` makes
  from the caller's frame pointer, at or below that pointer. `callee_frame_keeps` is
  `callee_keeps` with these premises. `ClearBelow` says that no MIR block has a byte in
  `[low, frame)`; it holds for a smaller range (`clear_narrow`) and after a block is added
  outside the range (`clear_append`). A defined `allocate_stack` adds one block at the address
  the machine chose (`allocated`). `FreeSlot` is what MIR's tests ask of that choice: not null,
  aligned, inside the address space, and inside a range that no block has a byte in.
  `slot_aligned` and `frame_slot` give a `FreeSlot` for the slot of `emit_with_storage`, from the
  frame pointer's alignment, the offset's alignment from `align_up` and a clear range of the
  frame. `stack_slot` gives it for a slot in wasm64's stack below `stack_top` (8 MiB), past the
  frame pointer that `aligned_prologue` makes, from a type's alignment that is a power of two no
  larger than the frame's `2 ^ k`, as `emit_prologue`'s contract states for each local and
  `emit_with_storage`'s `slot` contract states for the slot (the type's alignment in the active
  layouts, `active_align`), with its offset a multiple of it. At a free slot, MIR's tests pass and the allocation is defined (`slot_allocates`), it
  keeps the match (`matches_allocate`), and the space above the slot stays clear for a nested
  slot (`slot_clear_above`). The new block keeps the blocks clear below the frame
  (`allocate_keeps_clear`); a store through a pointer (`store_keeps_clear`) and a free
  (`free_keeps_clear`) keep them clear too. `copy_argument` runs the prologue's copy of an argument passed by
  address into its home, `argument_reads` gives the bytes it reads back, and `wide_argument`
  gives the callee's `WideMatches` for a 128-bit argument.
- `FirstFrame`: the first frame. When the placement puts each static at or above the stack's
  top, as the backend does with its data above the 8 MiB stack, no block of MIR's first memory
  has a byte below that top (`first_clear`), and a mapping of pages from `_map_pages` keeps the
  range clear (`map_keeps_clear`). `map_keeps_clear` no longer takes `top ≤ address` directly: it
  takes `MapRetCap` from `RattleWasm.Allocator` with a non-zero return value and derives
  `top ≤ address` through `map_pages_returns_above`. `placed_first_clear` gives `first_clear` for
  a placement read from a list of addresses at or above the top (`place_of`), which `data::place`
  gives from its base (its `above` contract).
- `BodyWrites`: a body's writes. `RunsWithin` is a `RunsUnder` run with its `FrameWrites`, beside
  `ExitsWithin` and `ReturnsWithin`. Each
  join of `Bodies` carries the writes of its parts (`within_then`, `within_block`,
  `within_exit`, `within_cond`, `within_misses`, `within_switch`, `passes_within`), and a leaf
  run gives them from what it did to linear memory (`within_same`, `within_store`,
  `within_copy`, `within_widen` for a nested callee). `callee_run_keeps` gives
  `callee_frame_keeps` its `FrameWrites` from such a run of the callee's body, and
  `callee_run_keeps_blocks` recovers the caller's match after a callee that also wrote into live
  caller blocks and freed its own stack blocks. `WithinStatement`, `WithinBody`, `WithinArms`,
  `statement_ends_in`, `body_ends_in` and `arms_ends_in` carry any reflexive, transitive write
  relation over `Induction`'s body induction (with `to_lowers_body` and `to_ends` forgetting it);
  `body_ends_within` instantiates it at `FrameWrites` (`finishes_runs_within` gives `RunsWithin`),
  and `body_ends_or_blocks` at `FrameOrBlockWrites`.
- `Aggregates`: aggregate locals in their homes. `AggregateMatches` adds to `WideMatches` the
  homes of locals that are neither scalars nor 128-bit integers: each home holds bytes that the
  local's MIR layout encodes its value to (`Stored`). A run that keeps linear memory keeps the
  match (`aggregate_matches_keep`), and a write only inside a home of bytes that encode a new
  value gives the MIR state with that value (`aggregate_matches_write`). The prologue's copy of
  an argument passed by address gives the callee's local its value (`aggregate_argument`). A
  call's aggregate argument meets that lemma's premises (`call_argument`): the caller pushes the
  address of its own home of the copied local (`argument_home`), the callee's parameter holds it
  after `call` (`entered_argument`), and the callee's writes below the caller's frame pointer
  leave those bytes as they were. The stores of a 128-bit overflowing result's two fields give the local MIR's pair
  (`overflowing_fields_matches`).
- `Bodies`: whole bodies. `RunsUnder` is a code run that holds under every list of outer
  control frames, with one count of steps, and that leaves a list of inner frames open (none for
  code that runs to its end, the frames inside the target for code that stops at an exit). Runs
  compose in sequence (`runs_then`). A `block` around a body that ends or leaves by `exit 0`
  keeps such a run (`block_runs`, `block_exits`). `cond_runs` joins the condition test with the
  chosen body. A switch's key test that misses changes nothing (`key_misses`), and the first key
  that hits runs its arm and branches to the end of the switch (`switch_hits`). A body that ends in
  the backend's return code leaves through the function frame to the caller
  (`body_returns_word`), and one that returns an aggregate copies it to the caller's hidden
  address first (`body_returns_hidden`). `loop_passes` runs `n` passes of a loop body, each
  followed by the closing `br 0`. `ExitsUnder` is code that leaves by a branch `depth` frames
  past it: MIR's `exit` (`exits_at`), a `block` whose body exits past it (`block_exits_past`),
  and a loop whose last pass exits past the loop after `n` passes (`loop_exits_past`).
- `Induction`: a whole body's run, by induction over its statements. `Reaches goal t` is a path
  through a MIR tree's choices and answers to a `ret` (or, for `none`, a fault); `Spins n t` is a
  path through at least `n` silent steps that has not ended. `reaches_bind`, `faults_bind`,
  `spins_bind` and `spins_after` carry them through `>>=`. `LowersBody`, `LowersStatement`,
  `LowersArms` and `LowersKeys` state the code that `emit_body` writes, under the backend's control
  stack, for a sequence, a `block`, a `loop`, a `Cond`, an `exit` (its `br` at `wasm_depth`) and a
  switch, whose every matching key runs its own copy of the arm's body, with a `return` and every
  other statement a leaf. `body_ends` and `statement_ends` then show that,
  from any state that `Holds` the MIR locals and for every `fuel`, the code ends as MIR's
  `run_body` does: `run_body` reaches a fault; or the code runs to its end, exits by its `br`
  (`ExitsUnder`) or returns (`ReturnsUnder`), in a state related to the flow that `run_body`
  reaches; or the code has not stopped after `fuel` steps while `run_body` spins at least `fuel`
  steps, as a loop that MIR repeats without end. Each leaf's run, each condition's push, each
  switch subject's store and each return's run are premises.
- `WholeRun`: whole function and call runs. `plain_prologue_code` and `aligned_prologue_code` are
  the stack-pointer save and frame-pointer setup with and without the backend's alignment mask,
  and `plain_prologue_runs` and `aligned_prologue_runs` run them under any outer frames to the
  state `enter_call` and `aligned_prologue` give. `call_argument_runs` lifts `call_argument`'s
  copy run and its `AggregateMatches` result over any outer frames. `call_run` runs `call`, the
  callee's prologue, a copy and a body that returns through the function frame, ending in the
  caller state; a tail after the returning body statement is never run.
- `Shapes`: the bytes `emit_body` writes, by the shape of the code they encode. `BodyBytes`,
  `StatementBytes`, `ArmsBytes` and `KeysBytes` give the exact bytes around each control
  statement's bodies and leave a leaf's bytes, a condition's push and a switch subject's store
  open as parameters; `lowers_body` turns them into `LowersBody`, given that each open part
  encodes code with its premise. `BodySoFar`, `ArmsSoFar` and `KeysSoFar` state a body, a switch's
  arms and an arm's keys part way through, as the backend's loops emit them. The backend's
  `emit_body`, `emit_statement`, `emit_switch`, `emit_arms` and `emit_keys` ensure their output
  is such bytes (`BodyShape`, `StatementShape`, `ArmsShape`, `KeysShape`).
- `Invariant`: unbounded run invariants that need no step count known up front. `RunInvariant m I`
  states a fact preserved by every `step m`, lifted to `run_for` and every `Run m` by
  `run_for_keeps` and `run_keeps`; `AtMem P` lifts a memory fact and `exec_ins_pure_mem` handles
  every non-writing instruction. `Keeps m P Post Exit Ret code s` states that running `code` from
  `s` keeps `P` on linear memory at every step across sequences, `block`, `if_else`, unbounded or
  non-terminating `loop`, `br`, `br_if`, `call`, `return`, traps, `store_i64`, `memory_fill`,
  `memory_grow` (both outcomes), `atomic a_store` and `atomic a_cmpxchg` (hit and miss).
  `keeps_adequacy` lifts a `Keeps` proof of a module's start function to `(r : Run m) (t : ℕ) →
  P (r.state t).mem`.
- `InvariantExamples`: concrete proofs using `Invariant` on the instruction and control shapes of
  `_map_pages` and `_free_pages`: an atomic spin-lock loop (`lock_keeps_below`), an unbounded
  free-list walk that links a node while keeping aligned next-pointers above `top`
  (`walk_and_link_keeps`), a module combining the spin lock, `call`, `memory.grow`, `memory.fill`,
  atomic unlock and `return` (`alloc_demo_keeps_below`), and a `RunInvariant` example
  (`nop_keeps_below`).
- `FreeList`: sorted, non-overlapping, page-aligned free-list invariants (`FreeListAt`,
  `FreeListOk`, `FreeListStepOk`, `AllocInv`) and single-operation preservation lemmas for
  `_free_pages` (insertion, right/left coalescing) and `_map_pages` (take-whole, take-front,
  take-middle-split, take-middle-end, raw pre-fill variants, `memory.fill` and `memory.grow`).
- `Allocator`: unbounded `RattleWasm.Invariant` run proofs for `_free_pages` (`free_pages_keeps`),
  `_unmap_pages` (`unmap_wrapper_keeps`) and `_map_pages` (`map_pages_keeps`,
  `map_pages_keeps_all_steps`, `map_pages_returns_above`). Parameterized by headroom `cap`
  (`AllocInvCap` / `BigMemCap`), with `cap = huge_align` for all three routines. `_map_pages`
  refuses a size above `map_limit` (4 MiB below `2 ^ 64`), and before each walk its `room_code`
  returns 0 unless the memory, 2 MiB and `need` fit below `2 ^ 64` (`room_keeps`), so neither
  the aligned start nor `start + need` wraps.
- `Startup`: `_start`'s data-segment prefix. `data_prefix_instrs address count` is
  `[ const (vi64 address), const (vi32 0), const (vi32 count), memory_init 0, data_drop 0 ]`;
  `start_data_executes` runs it from a state whose segment 0 has `count` bytes and whose memory
  has room, and `start_with_data_calls_main` joins that run to `Proofs/RuntimeCalls`'
  `start_tail_runs` so a module whose `_start` is the data prefix followed by
  `call main; i32.wrap_i64; call proc_exit` exits with `main`'s returned word modulo 256.
  `start_with_prefix_calls_main` takes any extra prefix run that keeps the stack and frame list
  empty between the data prefix and the call-main tail, giving the hook for argument preparation,
  and `start_with_size_queries_calls_main` uses it for the two WASI size queries
  `prep_arguments` emits first (`args_sizes_get` at `bounds + 48` and `environ_sizes_get` at
  `bounds + 56`, through `RuntimeOps.exec_prep_size_queries`).
- `RuntimeOps`: how the runtime's page routines and `_start`'s argument preparation meet MIR's
  memory operations. `map_pages_performed` shows `perform_memory wasm64 (map_pages size) (some
  address) memory` adds one zeroed `pages_block address size` and returns a pointer into it when
  `allocate`'s alignment, bounds and clearance tests hold; `map_pages_allocates` derives those
  tests from `Allocator.map_pages_returns_above` for a non-zero return; `map_pages_refused` shows
  the `none` choice leaves memory alone. `unmap_pages_performed` runs `perform_memory wasm64
  (unmap_pages pointer size) tt memory` to a holes update when `access` finds a live pages block
  and the range starts and ends on pages; `free_valid_hole_aligned` extracts that alignment from
  `Allocator.FreeValid`. `exec_prep_size_queries` runs the two WASI size-query instruction
  sequences, `exec_args_get`, `exec_environ_get` and `exec_prep_host_gets` run the runtime's two
  host pointer calls on its i64 pointer and buffer locals with `host_get_instrs`, and
  `exec_store_bound_zero` and `exec_store_bound_pair` run the `store_bound` writes.
- `RunsAs`: the lift from a simulation (`Simulation`) of the compiled function's wasm run to
  `RunsAs`. A clean step advances thread 0 while it is awake and passes over no pending write.
  `Simulation` is time-indexed: at every wasm time it gives a related MIR state, the segment of
  the walk to the next time (`CleanWalk` wrapped as a `Segment`, empty for a pause), and a finite
  `rank` that falls on every empty walk while the MIR state is running (`stays_drop`). An earlier
  draft demanded that an empty walk at a related state have no runnable thread (`no_idle`), which
  a wasm step that stays inside one MIR statement would refute; the finite rank replaces it, and
  `no_idle_within_rank` recovers the finite form: no run of stays outlasts the start rank.
  `runs_as_of_simulation` follows each wasm step's clean walk one MIR step at a time: every cursor
  is at a segment start or part-way through a real path (`CursorPlace`), so every runnable thread
  moves (`turn_at`, `fair`) and every checkpoint explains the wasm snapshot (`explains`) at a
  nondecreasing clock that reaches every target (`arrival_is_late`).
- `StepSimulation`: what statement-run proofs supply at each wasm step (`StepRuns`: related MIR
  state, clean walk, and the rank that drops on empty walks), its lift to `Simulation`
  (`simulation_of_step_runs`) and to `RunsAs` (`runs_as_of_step_runs`), related-state builders for
  a running or halted MIR state (`related_running`, `related_halted`) and for every mid-statement
  state of a big-step `Executes` run whose snapshot stays quiet (`related_at_time`, `related_at_end`).
  A wasm step only puts events in front of the state's event list (`EventsSince`, `step_events` in
  `Machine`), so an `Executes` run whose end has the start's event list keeps the start snapshot at
  every step (`quiet_of_executes`) and is a quiet stretch (`quiet_steps_of_executes`). A quiet wasm
  run that halts after `suc n` steps has `StepRuns` (`step_runs_of_quiet_halt`): the clean walk to a
  matching halted MIR state is taken at the halting step, and `suc n - k` drops at each quiet step
  before it.
- `StepJoin`: the per-step join for runs with non-quiet steps. A finite `Plan` is a chain of
  quiet big-step `Executes` stretches, each followed by one snapshot-changing step with a clean
  MIR walk, ending either in a halt (`plan_stop_halted`) or a stable related state. Building from
  the end, `plan_prepend_executes` and the argument-preparation wrappers
  (`plan_prepend_prep_size_queries`, `plan_prepend_prep_host_gets`) add quiet prefixes; every
  intermediate state of a quiet run, at any call stack or mid-statement point, relates to the
  same MIR state (`related_of_executes`). Related-state builders cover traps (`related_trapped_aborted`,
  `related_trap_panicked`, `related_trap_overflowed`), exits (`related_exited`), returns
  (`related_returned`), and an event step that keeps the same MIR running state
  (`related_running_after_event`, `related_running_after_wrote`). A plan at time zero gives
  `StepRuns` (`step_runs_of_plan`). Endless loops are handled by `LoopRuns`, a finite cycle with a
  rank that drops on quiet phases and a non-empty walk at every wrap when running, so
  `step_runs_of_loop` gives `StepRuns` without a halt. `keeps_at_step_runs` projects any `Keeps`
  proof to every time of a `StepRuns`, and `map_pages_at_step_runs`, `free_pages_at_step_runs`
  and `unmap_wrapper_at_step_runs` specialize it to the runtime page routines.
- `Examples`: executable tests that concrete modules step to expected outcomes, events and
  traps, including arithmetic, division by zero, memory load/store, block branches, if/else,
  loops with br_if, calls, fd_write iovecs and nwritten, placeholder WASI stack effects,
  memory64 addresses above 4 GiB, signed extension, stack order across calls, stack
  restoration at block exit, and a decoded module that runs `memory.init`, `data.drop` and
  `call_indirect` as the backend's start code and function pointer calls write them, with the
  traps for an empty slot, a slot past the table, a wrong type and a dropped segment.

## What is not proved yet

This library provides the checked model and the stated refinement obligation. It does not prove
that the wasm64-wasi backend satisfies `IsCompiledFrom`:

- `Simulation`, `Lowerings`, `Control`, `Pointers` and `Calls` prove only the lowerings above.
  `BodyWrites` joins `FrameWrites` over every join of `Bodies`, so a callee body's run built
  from them carries its writes; the leaves still take their own runs as premises, as below.
  `callee_keeps_blocks`, `callee_frame_keeps_blocks` and `callee_run_keeps_blocks` cover a callee
  that stores through a pointer into a caller's block when its updated memory's bytes match linear
  memory and came from the caller's entry memory. `placed_first_clear` takes as premises that the
  placement is `place_of` the addresses that `data::place` gives, and that `compile_program`
  calls it with `STACK_SIZE` as its base; no lemma yet ties a mapping's address to the page
  allocator. `stack_slot` takes the frame's clear range as a premise. `Codegen`'s invariant
  keeps the frame's alignment a power of two no smaller than each local's alignment, from
  `Codegen::new` and through each witness scope, and `emit_prologue` states that it emits the
  masked prologue with that alignment. `emit_with_storage` refuses a slot that is aligned more than
  the storage that `storage_extent` found in `Codegen::new`, which the invariant keeps no larger than
  the frame's alignment, so its `slot` contract bounds the slot's alignment by it and names the
  type's alignment in the active layouts. The wasm64 proofs' `WholeFunction` joins the emitted bytes
  of `prologue_code` to the aligned prologue run (`prologue_bytes_run`, through `coded_of_emits`
  and `prologue_code_runs`), and `function_call_run` runs a call's prologue bytes, an aggregate
  argument copy and a returning body as the call and return, with the code after the returning
  statement (`tail`, which `finish` fills with the trailing `unreachable` and `end`) never run.
  An aggregate argument
  other than a 128-bit integer is copied by `copy_argument`, and `aggregate_argument` gives the
  callee's MIR local its value from that copy, and `call_argument` ties a call's homes to the
  callee's `AggregateMatches`. Its premises are the facts that the codegen's contracts give:
  that the call passes `frame_address` of the caller's home (`PassesArgument`), that the
  callee's home and the caller's have one layout, and that the callee wrote only below the
  caller's frame pointer; `call_argument_runs` lifts its copy run under any outer frames, and
  `argument_function_call_run` joins `call_argument_runs`, the prologue and the returning body
  into one whole call run, returning the updated `AggregateMatches` beside it. The body's run is
  still a premise that
  no emit lemma supplies yet. `CallStatements` adds `ReturnsExact`, a `ReturnsUnder` with one
  step count for every outer frame and continuation. `call_leaf_runs` and
  `call_indirect_leaf_runs` join the caller's argument code, a direct or indirect call, the
  callee body's exact run, `frees_stack` and the result store into one `RunsUnder` call
  statement run, with the argument and result-store leaf runs still as premises.
  `call_depth_rec` gives well-founded recursion on call depth, `call_leaf_runs_at_depth` takes
  its callee body run from the recursion hypothesis at a smaller depth, and
  `stack_trap_is_overflow` maps wasm's call-stack trap to MIR's `stack_overflow` abort status.
  `Bodies` joins the runs of a body's code for
  blocks, `Cond`, a switch's arms, loop passes, exits and returns past each of them, and
  `Induction` builds a body's run from them for every statement kind, related to MIR's
  `run_body`. Its leaves are premises: each leaf statement's run, a condition's push, a switch
  subject's store and a return's run, which the emit lemmas do not give yet. `emit_body` states
  its output as an `EmitsBody`, and also that its bytes have the control shape `lowers_body` reads
  (`BodyShape`, from `Shapes`). The shape's open parts have byte-decoding lemmas in
  `proofs/Open`: a leaf's added bytes encode its exact instruction list (`coded_of_emits`,
  `coded_of_adds`, `coded_of_adds_all`); an operand push's bytes decode to its push instructions
  (`decode_pushes_operand`, `decode_pushes_operand_bytes`), and a boolean push runs to
  `vi64 (cond holds 1 0)` (`operand_runs_bool_under`); a switch subject's store bytes decode to
  its masked push and `local.set tmp` (`decode_stores_switched`), and its mask and `local.set`
  tail run to `tmp` for bits that fit the mask (`mask_runs_switched`,
  `stores_switched_tail_runs`). `proofs/Join` joins a body's or statement's `BodyBytes` or
  `StatementBytes` shape to `BodyWrites.WithinBody` and `WithinStatement` (and arms and keys): from
  the bytes and the `Coded` decoder of each open part (a leaf's settling run, a return's
  caller-result run, a condition's push and a subject's store) it gives the `Induction` premises
  with their memory write bounds, so `body_ends_within` takes the joined body without a separate
  leaf premise. The leaf and return decoders still take each statement's run as a premise.
  `EmitsStatement` gives exact code for a
  scalar assignment, a store, a return, an exit, an abort, an unreachable statement, a block, a
  loop, a `Cond`, a switch and a statement with storage or a witness, and only that the code grows
  for a call, a constant read, a bulk or vector statement and the assignment of another rvalue or
  into a unit or fixed local. `Induction.body_ends` still
  builds a `RunsUnder`; `BodyWrites.body_ends_within` carries `FrameWrites` (`finishes_runs_within`
  gives `RunsWithin`) over `WithinBody`, and `body_ends_or_blocks` carries `FrameOrBlockWrites`,
  with leaf, switch-subject and return write bounds as premises.
  The wasm64 backend's `proofs/Statements` runs some leaves from the bytes `emit_statement`
  states, on operands that are copied scalar locals or constants: a scalar assignment of a copy;
  of an integer compare; of plain wrapping `+`, `-`, `*`, `/` and `%`; of strict, saturating and
  carrying integer arithmetic through the `i64` temporaries; of a strict float `+`, `-`, `*` or
  `/`, float compare and `copy_sign`; and of a float `-x`, strict `abs`, `sqrt`, rounding to a
  whole number and `is_nan`. It also runs a 128-bit compare into a boolean local, where each
  operand is a copied 128-bit local or a constant, and `wide_matches_scalar_store` keeps
  `WideMatches` across the scalar store. MIR's run of a copy, of a unary statement and of a binary
  statement goes with them. Each run takes as premises the `Home` each `LocalInfo` stands for and
  that a value has its local's kind; `constant_supplies` gives a constant operand's premise from
  MIR's read of a boolean, `usize`, raw pointer, integer or float constant,
  `nan_constant_supplies` that a `maybe_nan` constant's pattern holds its value, and
  `wide_constant_supplies` a 128-bit constant's. The specs of `emit_binary` and `emit_unary` tie
  the lowering's scalar to the one `scalar_of` gives for the rvalue's type, and a 128-bit
  compare's sign to its type, and `emit_scalar_constant` pushes `constant_val` of the constant's
  scalar and bits. The scalar integer `-x`, `!x`, `abs`, counts, byte swaps, bit reversal,
  `min`, `max`, bitwise operations, shifts and rotates of `IntOps`, `Counts` and `Swaps` each have
  a statement run too.
- Floats: `min` and `max` have no lowering (the backend refuses them), and no lemma relates
  `fb_min` or `fb_max` to MIR's `minimum` or `maximum`. The backend refuses a
  cast to or from a 128-bit integer and a saturating cast between integers or to a float or
  `bool`, so these have no code to prove.
- 128-bit integers: the backend refuses casts between 128-bit integers and floats, saturating
  casts to 128 bits, `any_nan`-mode add and subtract, saturating shifts and saturating division
  and remainder, so these have no lemma. `WideOverflowing` gives `OverflowingAdd` and
  `OverflowingSub` their wrapped result and overflow flag, and stores them, and the two fields
  of `OverflowingMul`, into the aggregate's 16-byte and 1-byte fields; `overflowing_fields_matches`
  gives the MIR aggregate local the pair from what those stores leave, for a struct whose two
  fields are the number and then the flag. A strict add,
  subtract, shift or multiply whose MIR result is undefined runs to the out-of-bounds trap,
  which gives the exit status of an `overflowed` abort, not a `panicked` one. The push of a
  128-bit shift's scalar count and of a cast's narrower operand is joined to a copied integer
  local's home and to a constant (`int_local_pushes`, `exec_const`), and
  `proofs/Ties.antt` ties `scalar_load` to that load. The backend's `count_runs` and
  `widen_runs` (`proofs/Statements.antt`) unfold `LoadsShiftAmount` and `Widens` into the
  operand's push, which runs from every state `Matches` holds in. `shift_apart` and
  `cast_apart` prove the operand, count and result locals apart from each other and from the
  frame pointer's from `FixedLocals`, the layout `Codegen::new` gives. `shl_count_assign`,
  `shr_count_assign` and `cast_up_assign` feed both into the shift and cast lemmas.
  `proofs/Ties.antt`
  ties `WideArith`'s instruction lists, the overflowing add, subtract and multiply pieces, and
  their field stores to what the specs say `wide.rt` emits.
- `Lowerings`, `FloatSimulation` and `WideSimulation` state their own instruction lists. The
  backend's `proofs/Ties.antt` proves each list equal to the code that the backend's specs say
  `emit_binary`, `emit_unary` and `assign_wide_binary` emit, through `int_ty_of`,
  `binary_op_of` and `unary_op_of`: one lemma for each lowering above, and the halves loads and
  stores of `LoadsHalves` and `StoresHalves` where both halves name one home's offset. The specs
  name, for each operand piece, the MIR operand it reads and that operand's home, and
  `emit_statement` states the pieces of a scalar assignment; no lemma yet runs those pieces to
  the integer lemmas' locals, nor joins these lowerings into the run of a whole statement from
  `EmitsPieces`.
- There is no proof of `RunsAs` or `IsCompiledFrom` for the code generator in
  `compiler/backend/codegen/wasm64`. The generator states the bytes its byte writer, its
  small instruction helpers and its module section writers emit, and the pieces of a scalar
  assignment of an operand, unary or binary rvalue, and the code of a store, a return, an exit, an
  abort, an unreachable statement, a block, a loop, a `Cond`, a switch and a statement with storage
  or a witness. For a call, a constant read, a bulk or vector statement, and the assignment of
  another rvalue or into a unit or fixed local, it states only that the code grows, not what they
  emit. `compile_program`'s bytes are the `binary_bytes` of a `Binary` that has
  `Fits`, so `decode` gives that `Binary`'s `module_of`, and `decode-some` gives a module when
  the `Binary` also has `Decodes`. `compile_program` states `Decodes` for its `Binary`, so
  `decode-some` gives the `Module` of every program it compiles. It also states, for a source
  that targets wasm64 with `wasi_calls` and whose `main` takes no arguments and returns `u8`,
  that this module's start function takes and returns nothing. It also states, through
  `specs/Source.antt`'s `SourceFacts`, that its compiled entries' ids name the MIR functions that
  `source.program.functions` looks up, that its declarations have no MIR, that its data are the
  source statics apart from the runtime's input bounds, and that the callee of `source.main` is
  the compiled `main` entry that `compile_program` gives the runtime's exported `_start`. Its contract gives the facts
  `IsCompiledFrom` needs about the target, system calls, `main`'s signature, the start function's
  signature and the source's functions, statics and `main`. The backend's `proofs/Theorem.antt`
  proves `IsCompiledFrom` for the module `compile_program` returns under one premise,
  `ModuleSteps`: a `StepRuns` for every set of calls that may hang. No lemma builds it yet: the
  statement and call runs above are big-step, and `StepJoin` supplies the finite-plan, loop and
  runtime-`Keeps` join machinery without yet relating those particular runs to MIR states.
- Of the twelve modules that the backend's tests write, `read_binary` reads all
  twelve and every function body decodes. `decode` gives a `Module` for the one module with a
  `_start` export; the other eleven are library modules, which export their functions by name
  and have no entry point.
- The model covers a subset of Wasm that the backend can emit. More than one thread, SIMD
  instructions and some control instructions such as br_table are not modeled. Block, loop and
  if frames have no result arity: values leave them through locals or memory, not the stack.
- `step_host` models only `proc_exit` and `fd_write`. The other modeled WASI calls pop their
  declared parameters and return ENOSYS (52); `thread_spawn` returns its signed negative errno
  (-52). Each `other_call` pops its parameters and returns ENOSYS as well. `fd_write` traps on an
  out-of-bounds iovec or `nwritten` pointer instead of returning EFAULT, and does not model
  descriptor errors or partial writes.
- `wasi_calls` sees each guest pointer as a number, since `wasi.rt` passes pointers to the
  host as `u32`. So the table loads no buffer: a `wasi::fd_write` request shows the descriptor,
  the iovec address, the count and the `nwritten` address but not the bytes, and no call says
  what it may write into memory. `RequestOf` shows the same request, so `MirExplains` matches an
  `fd_write` event (`Proofs/SystemCalls`' `fd_write_matches_its_event` and `Proofs/RuntimeCalls`'
  `fd_write_step`), but neither says which bytes were written: that needs the raw calls to take
  pointers. `start_calls_main` assumes `_start`'s body is the runtime's `call main; i32.wrap_i64;
  call proc_exit` tail; `start_with_data_calls_main` covers the data-segment prefix before that
  tail. `PrepArguments` proves `widen_pointers`' loop and `RuntimeOps` the size queries and host
  pointer calls of `prep_arguments`; `StepJoin` lets those runs extend a plan as quiet prefixes,
  but no single run covers the whole `prep_arguments` sequence yet. `RuntimeLift` lifts the
  runtime routines' `Keeps` proofs to the states `RunsAs.Simulation` relates, and `StepJoin`'s
  `keeps_at_step_runs` projects them to every time of a `StepRuns`.
- `//compiler/backend/codegen/wasm64:wasm64_backend_test` proves the backend's own contracts:
  no overflow, no lossy cast and no out-of-bounds index, for every input. It also checks
  `proofs/Theorem.antt`'s `compile_program_compiled_from`, which gives `IsCompiledFrom` from
  `compile_program`'s postcondition and `ModuleSteps`. No proof yet connects that result to
  `RattleBehavior.Allows` and `RattleBehavior.MayReach`.

## Checking

```
antt check src        # in this directory
bazel test //compiler/backend/refinement/wasm:wasm_test
```
