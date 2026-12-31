# wasm64 backend

This crate emits a wasm64 (memory64) WebAssembly module for `BuildTarget::Wasm64Wasi`.
It is a native backend: it lowers MIR functions to WebAssembly instructions, not to an
interpreter.

## ABI

- Linear memory holds the stack and all aggregates.
- Pointers, `usize`, `isize` and references are 64-bit addresses (`i64` in wasm).
- Scalars up to 64 bits (booleans, integers, floats, pointers) cross function boundaries as
  one wasm value: `i64` for booleans and integers (narrow integers are kept canonically
  extended in the `i64`), `f32` and `f64` for floats.
- Values wider than 64 bits (128-bit integers) and aggregates live in linear memory and cross
  function boundaries by `i64` address. Aggregate parameters are copied into the callee frame;
  aggregate results use an extra hidden `i64` result pointer after the declared parameters.
- Each function has a stack frame in linear memory growing down from the mutable `i64` global
  `0` (the stack pointer). Scalar and fixed locals have aligned homes in the frame.

Layouts come from `compiler/backend/abi/layout`; `src/abi.rt` maps MIR types to the ABI classes
above and encodes the wasm function type. The layouts are the 64-bit little-endian layouts, with
pointer size 8 and alignment 8.

## Operand stack

`Codegen::op` accepts an `Instruction`, not a byte. `src/typed.rt` checks operand types as it
writes the code. Calls use the callee's signature, including the table index for an indirect
call. Each control frame records its entry height and result. Unreachable code may pop an
unknown value at that height, but cannot consume a value below it. Both arms of an `if` must
leave the expected result. A statement must leave an empty operand stack and restore the
control depth. A mismatch gives `Refusal::IllTyped` before the function can be assembled.

The body and its deferred prologue are checked separately before they are joined. The AnTT
model of `TypedEmit` is still the list of encoded bytes. The stack check does not establish
what an arithmetic operation computes.

## Contracts

The crate's contracts say which bytes it writes, against `RattleWasm.Encoding` in
`compiler/backend/refinement/wasm`. The crate uses `//compiler:wasm_logic`, which adds that
library to the front end's logic.

- `Emit`, in `src/encode.rt`, is modeled by its list of bytes. Each method appends what it says:
  `byte` one byte, `raw` the slice, `u32`, `u64` and `count` `uleb value`, `i64_bits` `sleb bits`, and
  `i64` the `sleb` of the value's two's complement bits.
- `specs/Lib.antt` names the facts a helper gives: `Appends old new bytes`, and
  `Adds old new instr`, which says the new bytes encode `instr`.
- The `Codegen` helpers `i64_const`, `i32_const`, `local_get`, `local_set`, `local_tee`,
  `memory_copy` and `memory_fill` add the one RattleWasm instruction they name, and `op` appends
  the byte of a typed `Instruction`. Each changes only the output in the `Codegen` model.
  A local helper names the local by the `number` ghost member of `WasmLocal`, which `index`
  returns. `load_scalar_at` and
  `store_scalar_at` add the scalar's load or store: an extending `i64` one for a boolean or an
  integer up to 64 bits, and `f32` or `f64` for a float. A 128-bit integer has none.
- `Codegen::new` starts with no bytes. `Codegen::finish` states that its final bytes are a prefix
  (the frame prologue), its bytes so far, then `0x00` and `0x0b`. `compile_function_with_places`
  states that a compiled function's `code` has that form, with its bytes before the ending
  equal to what `EmitsBody` gives for its MIR body from no bytes.
- The section writers in `src/module.rt` (`section`, `encode_types`, `encode_imports`,
  `encode_functions`, `encode_memory`, `encode_global`, `encode_table`, `encode_exports`,
  `encode_elements`, `encode_code` and `encode_data`) and `abi::encode_func_type` append the
  bytes that `RattleWasm.Binary` gives for their section. `specs/Lib.antt` maps the backend's
  `ValType` to RattleWasm's and its imports, exports and code entries to `Binary`'s.
- The assemblers in `src/module.rt` give, when they succeed, the `binary_bytes` of a `Binary`
  whose bodies are their functions' code entries. `link`, `link_with_host`, `link_with_data` and
  `program::compile_program` give the `binary_bytes` of a `Binary` too. Each of these `Binary`s
  has `Fits`, so `RattleWasm.Proofs.Decoding.read_binary-binary_bytes` reads it back from those
  bytes, and `decode-binary_bytes` says that `decode` gives its `module_of`. The bytes are in a
  `Vec` on a 64-bit target, so they are fewer than 2^64, and so is each section; the counts and
  numbers in them are `u32`s and `u64`s, and a local run's count stops at the largest u64.
- `program::compile_program`'s `Binary` also has `RattleWasm.Proofs.Modules.Decodes`. Each
  import comes from `wasi::used_host_imports`, whose imports are all host calls that the model
  knows (`specs/Link.antt`'s `AllModeled`). `link_with_data` refuses an export or a table entry
  that names a host import, so `_start` and each table slot name a defined function, and it
  checks each body is code.
- Given a ghost `source` whose program targets wasm64 with `wasi_calls` and whose `main` takes no
  arguments and returns `u8`, `compile_program` also gives the module that its `Binary` decodes
  to, and states that the module's start function takes and returns nothing. `specs/Program.antt`
  names these facts `DecodesModule` and `ProgramFacts`. `link_with_data` checks that an export
  list whose first export is `_start` gives it a function with empty parameter and result lists
  (`FirstStartTyped`), and `assemble_module_with_data` keeps each function's parameter and result
  lists equal to its function-type entry (`TypedRows`).
- `compile_program` also relates its ghost `source` to its `entries`, `declarations`, `data` and
  `main`, through `SourceRequires` in `specs/Source.antt` and the `SourceFacts` it gives back:
  each entry's id names in `source.program.functions` the MIR function that `function_of` gives
  for the entry's function, each declaration has no MIR function, each datum is a source static
  except the runtime's input bounds, every source static has its datum, the source's foreign code
  is the default `no_foreign_code`, and the callee of `source.main` is the compiled `main` entry,
  whose id is the `main` parameter that `compile_program` gives the runtime's exported `_start`.
- An operand lowering states its code as `EmitsPieces`: pieces of fixed code, and each operand
  read from its home, the frame slot at the offset its `LocalInfo` gives, through
  `PushesOperand` and `LoadsHalves`. `emit_unary`, `emit_binary`, `emit_scalar_rvalue` and the
  `assign_wide` lowerings give it with their list of operands. `emit_statement` states, for an
  assignment of such an rvalue into a scalar local, `AssignsScalar`: the target's home address,
  the rvalue's pieces and the store. For an exit it states a `br`, for an abort or an
  unreachable statement the `unreachable` or trapping load it emits, and for a block, a loop and a
  `Cond` the bytes that open and close the wasm `block`, `loop` or `if`, around the `EmitsBody` of
  each inner body. For a store it states the place's address (`PushesPlace`) and the value's store
  (`StoresValue`); for a return, the stack pointer's reset, the result's copy or push and the
  `return` (`ReturnsCode`); for a statement with storage, the store of the storage's address into
  its local (`OpensStorage`) before the body; for a witness, the table's push and set into its
  extra local before the body, which runs with the scope's variables after the enclosing locals;
  and for a switch, the masked subject's set into the first temporary (`StoresSwitched`), then a
  wasm `block` around each arm's key tests (`EmitsArms`, `EmitsKeys`) and the otherwise body.
  `emit_body` states `EmitsBody`: each statement's code, one after another, as MIR's `body_of`
  reads the statements. For a call it states `EmitsCall`: for a direct call, each argument
  passed as the callee's signature says (`PassesArguments`), the result address when the result
  comes back by address, the `call`, the stack the arguments took given back and the result's
  store (`StoresResult`); for a call through a function pointer or a method's table slot, the
  same around the slot's push and `call_indirect` (`CallsIndirect`); and for a call of a constant
  reader, the constant's read. For a constant read it states `ReadsConstant`: nothing for an empty
  `dest`, else the constant's address from the witness's table, a trap on a null one and the copy
  into `dest`.
  For an assignment into a fixed-size local it states `AssignsFixed`: a copy of the source's
  bytes (`CopiesSlot`), a wide constant's halves, an aggregate's fields stored one by one
  (`Constructs`), a repeat's element stored at each offset (`Repeats`), or the halves of a wide
  value, cast or operation. For an assignment into a unit local it states `UnitIntrinsic`: the
  code of an atomic store, fence, wait or wake, a WASI call or a call that unmaps pages,
  nothing for a prefetch, a spin hint or a black box, and no code for any other rvalue. For a
  bulk statement it states `Bulks`: the operands and the `memory.copy` or `memory.fill`, or the
  loop that compares bytes. For a vector statement it states `Vectors`: a copy of the whole
  vector, or its lanes built, folded or packed into a bitmask one at a time (`PerLane`). For
  every other rvalue it states only `Grows`: the code it emits starts with the code before it.
- `map_pages_code`, `free_pages_code` and `unmap_wrapper_code` in `src/runtime.rt` state
  `IsMapPages head locked`, `IsFreePages head` and `IsUnmapWrapper head`: each routine's code is
  the `EncodesCode` of `specs/Runtime.antt`'s instruction list, then `end`. Each step of
  `_map_pages` (`lock_if`, `round_up`, `room`, `search_step`, `take_range`, `grow_memory`, `unlock_if`)
  adds its named part of that list. The lists are `RattleWasm.Allocator`'s, with call index 0 for
  `_free_pages`; `proofs/Ties.antt` states that they equal the ones `RattleWasm.Allocator` proves keep every free-list range at or above `top` (under the
  free list's own `huge_align` headroom bound), so `map_keeps_clear` derives `top ≤ address`
  from `MapRetCap` instead of taking it as a premise.
- Each lowering that `emit_statement` reaches, and `emit_body`, states that its output only grows
  (`grows`), and that it keeps the frame pointer's local, the locals' list and the first
  temporaries (`keeps`), so a statement's operands are read from the homes that the statement
  before it left.
- `proofs/` holds the loop invariants of the LEB128 and section writers and their proofs;
  `proofs/Sections.antt` proves the import, export and code writers and the assembler.
  `proofs/Ties.antt` proves the instruction lists of `RattleWasm.Lowerings`, `FloatSimulation`,
  `WideSimulation` and `Allocator` equal to the code the specs say the arith, float, wide and
  runtime allocator lowerings emit.
  `proofs/Runtime.antt` proves the runtime's contracts.
  `proofs/Object.antt`, `proofs/Link.antt`, `proofs/Runtime.antt` and `proofs/Program.antt`
  prove the ties from compiled entries to the emitted module: `compile_named`'s definitions carry
  the compiled function's locals and code (`EntryObject`), `link_with_data` and `link_with_host`
  give a module whose function bodies are the relocated definitions' bodies and whose call and
  indirect-call indices are relocated (`RelocatedFunctions`), and `build`'s first definition is
  `_start` with `start_body`'s bytes and its twelve locals when the program has input bounds
  (`ObjectStartsWith`). `compile_program` exposes these in `ProgramFacts` and `SourceFacts`.
  `proofs/CallStatements.antt` proves direct and indirect call statement runs from a callee
  body's fixed-step return, gives well-founded recursion on call depth, and maps the call-stack
  trap to MIR's `stack_overflow` abort status.
  `proofs/Theorem.antt` states the refinement theorem: when `compile_program` returns bytes,
  they decode to a module (`decodes_to`), and that module `IsCompiledFrom` the ghost source
  (`compile_program_compiled_from`) given `ModuleSteps`, a related MIR state at every wasm step,
  which no lemma builds yet.

## Module

`src/module.rt` builds the module sections in order: type (1), import (2, only when there are host
imports), function (3), table (4, one `funcref` table, only when the program has function
pointers), memory (5, memory64 limits flags `0x04`/`0x05`), global (6, mutable `i64` stack pointer
initialized to the stack top, and a second mutable `i64` that holds the address of the thread's
first thread local when the program has thread locals), export (7), element (9, one active segment
that fills the table from slot 1), data count (12, only with data), code (10) and data (11, one
passive segment). Imported host functions come
first in the function index space, then defined functions. Function types are deduplicated. Locals
are run-length encoded. Host imports are the only place an `i32` value type appears; the module
itself uses `i64` for pointers and 64-bit values.

## Object and linker

`src/object.rt` writes a compilation unit as a `RWO64OB` v2 object: the wasm64 signatures of the
functions it defines and the functions it imports, each definition's locals and body bytes, every
direct call site and every indirect call site. A call site records the byte offset and length of
the placeholder function index and the callee's `ItemId`. An indirect call site records the offset
and length of the placeholder type index and the wasm64 type of the call. Objects end with a 64-bit
FNV-1a checksum; `decode_object` refuses short, truncated, trailing, wrong-magic, wrong-checksum,
malformed LEB128 and unknown value-type inputs with explicit `ObjectError` variants.
`compile_named` is `compile_object`, but its refusal also names the function that it is about.

`src/link.rt` joins objects into one memory64 module. It assigns imported host functions the first
function indices and each definition the next, rejects duplicate definitions, undefined imports,
duplicate host imports (`Duplicate`) and imports whose parameters or results differ from the
definition or host import (`Stale`), resolves exports and call sites, and re-encodes every call
index as LEB128 (so an index can grow when linking adds functions). The type of each indirect call
site comes first in the type section, and its index replaces the site's placeholder.
`link_with_data` also takes the function in each slot of the function table. `link_with_host`
takes the module's `HostImport`s and emits the import section; `link` is the same with no host
imports.
Malformed call sites and duplicate or memory-colliding export names are refused with `LinkError`.
The resulting module is assembled by `module::assemble_module_with_imports` with the memory64 flags
and stack global unchanged.

Before it assembles the module, `link_with_data` runs `check::is_body` on every function body and
refuses the link with `LinkError::Malformed` when one fails. `is_body` is proved to accept only
instructions followed by `end`, in canonical LEB128, so a successful link ensures
`AreFuncs b.types b.funcs b.bodies` as well as `Fits b`. That the generator writes such bodies is
checked at link time; it is not proved, so a backend bug shows up as a `Malformed` link, not as a
failed proof.

`Options::import_shared_memory` imports a shared memory64 memory from the wasi-threads host as
`wasi` `memory` instead of defining one. A shared memory needs a maximum page count, and the
memory section is omitted so the imported memory is the module's only one. wasmtime's wasi-threads
instantiates the module again for each thread and shares that imported memory across instances.

`src/target.rt` is the wasm64-wasi target profile, the one place that keeps the target's facts: the
wasm page size, the 4096-byte page of the free list, the 2 MiB alignment of large mappings, the
8 MiB main stack, the most pages of a shared memory, and whether a program starts threads. A
program starts threads only when it contains a `Spawn`; then its memory is shared, the runtime
locks its free list and a futex wait blocks. Memory only grows, so the runtime reuses the pages
that a program gives back. The program, the runtime and the generator of each function read it.

`src/program.rt` compiles a whole program into one object and links it with the runtime. The
memory holds the main thread's 8 MiB stack first, then the data of statics, then the tables, then
the main thread's thread locals, then one 8-byte word that holds the first range of free pages,
then the heap. A static whose pointers
reach a function or a witness table has no wasm64 form yet. `compiler/backend/build/wasm` builds a
crate's program at baseline, dev or O3 with it.
Each level runs the specializer first, as the generator has no code for a call with generic
arguments; baseline inlines nothing. `compiler/cli/wasm` is the link step that calls it.

`src/tables.rt` gives each term that a `TablePointer` names one table, and one to each part of
those, so two table pointers are equal exactly when their terms are the same. Its key writes a
term out in full, so two functions that name the same term find the same table. `IsSame` compares
two tables by address, and two known terms by key. The layout crate's `Types` makes each table's
term, and finds its layout, its parts and its methods, as the interpreter does.

A table at address `A` holds these 8-byte words:

| Address | Word |
|---|---|
| `A - 8 * (i + 1)` | The function table slot of the witness's method `i`, or 0 if the method has no code |
| `A` | The type's size, or 0 for a witness or a constant |
| `A + 8` | The type's alignment, or 0 |
| `A + 16 + 8 * i` | The address slot of the witness's trait constant `i`, up to 64 |
| `A + 528 + 16 * i` | The 16-byte value cell of the witness's trait constant `i`, up to 64 |
| `A + 1552 + 8 * i` | The address of the table of the witness's part `i` |

The methods lie below `A` because a call through a table knows the method's index in its trait,
but not how many parts the witness has. A method of a generic impl is the copy that the
specializer wrote for the witness's arguments. A call through a `dyn` loads the slot and does a
`call_indirect`, as a call through a function pointer does. The tables follow the data of statics
in the same data segment. A trait constant resolves at link time to its address slot or inline
value cell, and a `ReadConstant` of a generic impl reads it through the table.

A `WithWitness` scope binds its witness in a wasm local and its terms in a `TermScope`. A term
opened by that scope lowers when it is a part of the witness or a built-in bundle witness. A
bundle witness's table is made at runtime from pages that `_map_pages` gives, because its parts
depend on the outer witness's table and the table must outlive the call. Any other witness-opened
term is refused. A local whose type names a witness-opened term gets its layout from the scope's
types instead of the static layouts. A `WithStorage` slot whose type the scope's types align more
than the static layouts that sized the frame is refused, as the frame would not align it. The
`slot` contract of `emit_with_storage` names the alignment its type has in the active layouts
(`active_align`: the innermost scope's layouts, or the codegen's own when no scope is open), so a
proof cannot pick a smaller one. The function prologue is deferred until the body is known,
because witness-scope locals can grow the frame after code generation starts, and every recorded
call site offset moves past the prologue.

`src/pointers.rt` gives each function that a function pointer names one slot in the function
table, from slot 1. A function pointer is its slot number as an `i64`, so a pointer is never 0, as
the niche of `Option<fn()>` needs. A call through a pointer is a `call_indirect` of that slot. A
pointer to a generic function at known arguments names the copy that the specializer wrote for
those arguments. The program finds the copy by a key, which holds the function's id and each
argument's term key.

## Runtime and test runner

`src/runtime.rt` is the wasm64 runtime object. It imports the program's `main` as `[] -> [i64]` and
WASI's `proc_exit` as `[i32] -> []`, and defines `_start`, `_panic` and `_overflow`. The object of
a program also defines `_map_pages` and `_unmap_pages`, which `MapPages` and `UnmapPages` call.
The object builders return `Refusal::TooLarge` if a segment length or a call offset exceeds
`u32::MAX`. Module assembly checks import, export and table counts after including the memory
entry or reserved slot. Writing a table also checks the address of each inline constant.

The page routines keep a list of the free ranges of the heap in address order. Each range starts and ends at a
multiple of 4096 bytes, the page size of the semantics. A range holds the address of the next
range at its offset 0, and its end at offset 8. `_unmap_pages` adds the pages a program gives back
to the list, and joins them to the free ranges next to them. It ignores zero bytes and any size
larger than the whole pages that fit between the start and `u64::MAX`. This check precedes both
rounding up the size and adding it to the start. `_map_pages` takes the first range
that is large enough, from its start, and fills the pages with zeros. It grows the memory only
when no range is large enough, and adds the new pages to the list first, so that they join a free
range at the end of the heap. A size of 0, or one within 4 MiB of `u64::MAX`, gives a null
pointer, as does a memory that cannot grow or one whose end, plus 2 MiB and the size, passes
`u64::MAX`, so no aligned start or end wraps. The routines take a lock only in a program that starts
threads, as `src/target.rt` decides. `_start`
copies the data segment into memory with `memory.init` when there is one, calls `main` and passes
its returned status to `proc_exit`. `_panic` traps with `unreachable`; `_overflow`
and the strict arithmetic checks emit an out-of-bounds `i64.load` from address `-1`, which faults
as a memory trap. `host_imports` names the WASI `proc_exit` host import and `start_export` names
`_start`. `options` exports the module's linear memory, as a WASI command requires, with a 64 KiB
stack.

`bazel/run_tests.sh` runs a harness whose name ends in `.wasm` with `wasmtime run -S threads=y
-W shared-memory=y` (using `$WASMTIME`, or `wasmtime` when unset), and maps a wasm trap to the exit
status the x86 runner expects: `unreachable` becomes 132 (panicked), and every other wasm trap, such as an
out-of-bounds memory access, an integer divide by zero or an exhausted call stack, becomes 133
(ran out of room). The `rattle_test` rule passes the pinned wasmtime executable as `WASMTIME` to
every test wrapper.

The pinned wasmtime is 46.0.3, the newest release that still implements wasi-threads. Wasmtime
40.0.0 requires `-W shared-memory=y` to create a shared memory, and wasmtime 47.0.0 removes the
`-S threads` flag and prints a warning before then. A wasi-threads module imports `wasi` `memory`
as a shared memory64 memory with a maximum, imports `wasi` `thread-spawn`, and exports `memory`
and `wasi_thread_start` with signature `(i32, i32) -> ()`.

## MIR coverage

`src/codegen.rt` lowers assignments, loads/stores, address-of, projections (fields, elements,
further offsets, unaligned), scalar and fixed locals, struct and enum construction and extraction,
enum tags, direct calls (including aggregate arguments, hidden results and calls within the
module), conditionals, blocks, loops, exits, switches, storage blocks (`WithStorage`), returns,
traps (`Abort`/`Unreachable`), scalar unary and binary operations, casts, rounding casts,
saturating casts from floats, rounding to a whole number, chosen NaN bits and bitcasts, `select`,
`black_box`, `transmute` (also to and from aggregates), size/alignment queries (also from a
table), constants, the addresses of statics, thread locals and tables, comparisons of tables and
their parts, function pointers, calls through function pointers and through tables, bulk memory
operations, atomics, repeated arrays, and operations on vectors.

`src/codegen.rt` keeps the generator's state, the prologue, statement dispatch and the entry
points. Each family of lowerings has a file under `src/codegen/`: `arith.rt` for scalar
arithmetic, comparisons, casts and floats, `wide.rt` for 128-bit integers, `calls.rt` for calls,
returns, routines, WASI imports and witness tables, and `memory.rt` for place addresses,
aggregates, repeats, bulk operations and atomics.

`src/codegen/locals.rt` gives each wasm local its value type: `I64Local`, `F32Local` or
`F64Local`, or `AnyLocal` when a scalar picks the type. Code that needs an `i64` local cannot be
given a float one, and no code makes a local's index by adding to another's.

`src/codegen/vectors.rt` writes out a vector operation a lane at a time, as each vector type has a
known number of lanes. It lowers the operations that source code makes: lane-wise operations
(`EachLane` and `AllOnesIf`), `Select`, `Fold`, `ToBitmask`, `Shuffle`, `Swizzle` over the whole
table, and the operations that keep each lane's bytes in place (`FromArray`, `ToArray` and
`Reinterpret`). A shuffle or a swizzle fills room at the end of the frame first, then copies it into
its destination, as the destination may also be an operand.

An argument of a fixed size is passed by its address, and the callee copies it into its frame
first. A 128-bit constant argument has no address, so the caller stores it under the stack
pointer, which it moves down 16 bytes until the call returns.

A constant of a `MaybeUninit` type, which `MaybeUninit::uninit` gives, is uninitialized bytes. Any
bytes are a value of it, so the code stores nothing for it, whether it is assigned, stored,
repeated or returned.

Strict integer arithmetic emits overflow checks and traps on overflow through an out-of-bounds
memory load, matching the interpreter's fault behavior and the runner's status 133. A user abort
emits `unreachable` and traps with status 132. Wrapping arithmetic wraps, and saturating
arithmetic clamps to the type's range. The two-result operations (overflowing add, subtract and
multiply, and widening multiply) give the value with its overflow flag or high half.

Rounding a float to a whole number uses wasm's `ceil`, `floor`, `trunc` and `nearest`, which rounds
ties to even. To round ties away from zero, the code adds 1, with the sign of `x`, to `trunc(x)` if
the part that `trunc` drops is at least one half. An `f32` does this in `f64`, where each step is
exact. A saturating cast from a float uses wasm's `i64.trunc_sat`, which gives 0 for a NaN, and then
clamps to the range of a narrower type. `ChooseBits` gives its operand, as any bits may stand for
a NaN.

Wasm has no instruction that reverses the bytes or the bits of an integer. `SwapBytes` and
`ReverseBits` swap the halves of each group of 16, then of 32 bits in parallel, and then the
halves of the word. `ReverseBits` first does the same for groups of 2, 4 and 8 bits. An integer
narrower than 64 bits first moves to the top of the word, so that its reversal ends in the low
bits.

A 128-bit integer lives in linear memory as two `i64` halves. Bitwise operations, add, subtract,
wrapping and strict multiply, division, remainder, shifts, comparisons, negation, reversal of bytes
and bits, counts of bits and casts to and from narrower integers are lowered on the halves. A
strict multiply multiplies the magnitudes. It traps if both high halves are not zero, if the high
half of a cross product is not zero, or if adding a cross product carries out of the high half. A
signed multiply also traps if the top bit of the product is set, unless the product is -2^127.

A 128-bit division without high halves is one `i64` division. Else it is long division, one bit
of the quotient in each of 128 steps. A signed division divides the magnitudes, then negates the
quotient if exactly one operand is negative, and the remainder if the dividend is. A division by
zero traps, and so does a strict division of -2^127 by -1.

A system call such as `wasi::fd_write` calls the WASI host import of that name. `src/wasi.rt` lists
these imports. The `report` system call, with which a panic prints its message,
is an `fd_write` of one iovec to standard error. It gives the count written, or the negated errno,
as Linux's `writev` does. The iovec and the count take the 16 bytes under the frame, which nothing
else uses while the host writes. Another system call is refused.

A program that starts no threads, as `src/target.rt` decides, has nothing that can change the word
of a futex wait or wake it. There, a futex wait with no timeout returns at once, as a spurious wake-up, which the semantics
allows. A timed wait whose word still holds the expected value sleeps out its time: it is a
`poll_oneoff` of one relative timeout on the monotonic clock. The subscription, the event and the
count take the 96 bytes under the frame. A futex wake is `memory.atomic.notify`.

Vector operations that only MIR written by hand makes (`LaneIndices`, `GetLane`, `SetLane`,
`ShuffleBy`, `Swizzle` within blocks, `ToBools`, masked loads and stores, gathers, scatters and the
SHA-256 steps), vectors of 128-bit lanes, pointers to functions at unknown arguments, calls with
generic arguments, generic methods through a table, witness-opened terms other than parts and
built-in bundles, coroutine labels, casts between 128-bit integers and floats, saturating casts
between integers and widening carryless multiplication are refused with `Refusal::Unsupported`,
which names the MIR construct, rather than miscompiled. The build's specializer removes generic
calls before code generation, including calls inside functions with a `WithWitness` statement.

## Tests

```sh
bazel --output_base=<base> test --define checked=off \
  //compiler/backend/codegen/wasm64:all \
  //tests/runner/wasm:wasm_test
```

Building `wasm64_backend` checks its theorem. The package test selection also includes
`wasm64_backend_test`, which checks that same theorem. The separate test harness runs
as before; the build does not try to prove the harness itself.
The unit tests check LEB128 encoding, ABI scalar and aggregate layouts, function signatures and
passing classes, the exact lowering of the `add` function, memory64 module sections and exports,
internal calls, switch lowerings, strict overflow checks, panic and overflow trap bytes, the runtime
object's entry and trap routines, the call of `MapPages` to the runtime, host import signatures
and explicit refusals. Object tests cover
round trips (also of an indirect call site), single-bit damage at every byte, truncation at every
length and each decoder error.
`wasm64_modules_validate` runs the unit tests with `WASM64_MODULES` set, so each module that they
compile or link is kept. It also checks standalone compiled functions in single-function modules
and objects linked against their declared imports. The tests must succeed before the pinned
wasmtime compiles every module. This catches an invalid stack even if the byte checks pass.
The matrix includes strict float casts after NaN checks, rounding modes, saturating arithmetic,
division, overflowing signed and unsigned operations up to 128 bits, atomics, indirect calls,
vector lanes, storage and witness scopes, and traps.
Link tests cover cross-object call relocation in both object orders, longer LEB128 call indices,
exports and memory64 sections, host import linking and each `LinkError` variant. Module tests cover
the shared memory64 import encoding and the refusal of a shared import without a maximum. The
runner test links wasm64 fixtures with the runtime and runs them under wasmtime: a returning `main`
succeeds, a panic traps with status 132, and overflow, division by zero and stack exhaustion trap
with status 133. A release that would overflow during page rounding or addition leaves the
free list unchanged. The threads runner test links a wasm64 fixture that imports a shared memory64
memory, calls `wasi::thread-spawn`, waits for `wasi_thread_start` to write to the shared memory,
and passes through the Bazel runner under wasmtime with `-S threads=y -W shared-memory=y`.
The pages runner test maps pages, gives them back and maps them again. It checks that a mapping
gets the pages given back, as zeros, joined to the free pages next to them, and that a size too
large for the memory gives a null pointer.
