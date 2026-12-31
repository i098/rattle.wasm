#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspectModule, runModule } from "./runtime.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));

const EXPECTED = [
  { name: "hello", status: 42 },
  { name: "fib", status: 55 },
  { name: "gcd", status: 21 },
  { name: "squares", status: 91 },
  { name: "overflow", trap: 133 },
];

const HEADER = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
const HEADER_ERROR = "not a WebAssembly module (missing magic or version 1)";

const failures = [];
const fail = (name, message) => failures.push(`${name}: ${message}`);

const seed = 0x5eed1234;
let seedState = seed;
const nextU32 = () => {
  seedState = (Math.imul(seedState, 1664525) + 1013904223) >>> 0;
  return seedState;
};
const nextByte = () => nextU32() >>> 24;
const negativeI32 = () => -1 - (nextU32() & 0x7fffffff);

const lebU = (value) => {
  const out = [];
  let v = value;
  do {
    let b = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) b |= 0x80;
    out.push(b);
  } while (v > 0);
  return out;
};

const sec = (id, data) => [id, ...lebU(data.length), ...data];
const bytesOf = (parts) => new Uint8Array(parts.flat(Infinity));

const encS = (n) => {
  const out = [];
  let v = n;
  for (;;) {
    let b = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
      out.push(b);
      return out;
    }
    out.push(b | 0x80);
  }
};

function makeFdWriteModule(fd, iovs, iovsLen, nwritten, expectedErrno, memoryImport = null) {
  const body = [
    0,
    0x41, ...encS(fd),
    0x41, ...encS(iovs),
    0x41, ...encS(iovsLen),
    0x41, ...encS(nwritten),
    0x10, 0,
    0x41, ...encS(expectedErrno),
    0x47, 0x04, 0x40, 0x00, 0x0b,
    0x0b,
  ];
  const moduleName = [...Buffer.from("wasi_snapshot_preview1")];
  const fieldName = [...Buffer.from("fd_write")];
  const importEntries = [
    memoryImport ? 2 : 1,
    ...lebU(moduleName.length), ...moduleName,
    ...lebU(fieldName.length), ...fieldName,
    0, 0,
  ];
  if (memoryImport) {
    const importedModule = [...Buffer.from(memoryImport.module)];
    const importedName = [...Buffer.from(memoryImport.name)];
    importEntries.push(
      ...lebU(importedModule.length), ...importedModule,
      ...lebU(importedName.length), ...importedName,
      2, ...lebU(memoryImport.flags), ...lebU(memoryImport.min)
    );
    if (memoryImport.flags & 1) importEntries.push(...lebU(memoryImport.max));
  }
  const sections = [
    ...sec(1, [2, 0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f, 0x60, 0, 0]),
    ...sec(2, importEntries),
    ...sec(3, [1, 1]),
    ...(memoryImport ? [] : sec(5, [1, 0x04, 1])),
    ...sec(7, [
      2,
      6, ...Buffer.from("_start"), 0, 1,
      6, ...Buffer.from("memory"), 2, 0,
    ]),
    ...sec(10, [1, ...lebU(body.length), ...body]),
  ];
  return bytesOf([HEADER, ...sections]);
}

function runExpectingExit(name, module, expected) {
  try {
    const result = runModule(module);
    if (result.trap !== null) {
      fail(name, `unexpected trap ${result.trap}`);
    } else if (result.status !== expected) {
      fail(name, `expected status ${expected}, got ${result.status}`);
    }
  } catch (err) {
    fail(name, `threw ${err.constructor.name}: ${err.message}`);
  }
}

function checkFdWriteSignedArguments() {
  const cases = [
    ["negative iovs", makeFdWriteModule(1, -4, 1, 0, 21)],
    ["negative nwritten", makeFdWriteModule(1, 0, 0, -1, 21)],
    ["negative iovsLen", makeFdWriteModule(1, 0, -1, 0, 21)],
  ];
  for (let i = 0; i < 5; i++) {
    cases.push([`generated negative iovs ${i}`, makeFdWriteModule(1, negativeI32(), 1, 0, 21)]);
    cases.push([`generated negative nwritten ${i}`, makeFdWriteModule(1, 0, 0, negativeI32(), 21)]);
    cases.push([`generated negative iovsLen ${i}`, makeFdWriteModule(1, 0, negativeI32(), 0, 21)]);
  }
  for (const [name, module] of cases) {
    runExpectingExit("issue 111", module, 0);
  }
}

function checkFdWriteBadFd() {
  const badFds = [0, 3, 4, -1, 0x7fffffff];
  for (let i = 0; i < 5; i++) {
    const generated = nextByte();
    if (generated !== 1 && generated !== 2) badFds.push(generated);
  }
  for (const fd of badFds) {
    runExpectingExit("bad fd", makeFdWriteModule(fd, 0, 0, 0, 8), 0);
  }
  for (const fd of [1, 2]) {
    runExpectingExit("standard fd", makeFdWriteModule(fd, 0, 0, 0, 0), 0);
  }
}

function checkImportedMemory() {
  const importMemory = (flags, min, max) => {
    const imp = [
      1,
      4, ...Buffer.from("wasi"),
      6, ...Buffer.from("memory"),
      2, flags, min,
      ...(flags & 1 ? [max] : []),
    ];
    return new Uint8Array([...HEADER, 2, imp.length, ...imp]);
  };
  const fixtures = [["issue case", 7, 1, 2]];
  for (let i = 0; i < 10; i++) {
    const flags = [0, 1, 4, 5, 7][i % 5];
    const min = nextByte() % 4;
    const max = min + (nextByte() % 4) + (flags & 2 ? 1 : 0);
    fixtures.push([`generated ${i}`, flags, min, max]);
  }
  for (const [fixture, flags, min, max] of fixtures) {
    const mod = importMemory(flags, min, max);
    try {
      new WebAssembly.Module(mod);
    } catch (err) {
      fail("issue 112", `fixture ${fixture} is not valid wasm: ${err.message}`);
      continue;
    }
    const wantMax = flags & 1 ? max : null;
    try {
      const seen = inspectModule(mod).memory;
      if (!seen || seen.flags !== flags || seen.min !== min || seen.max !== wantMax) {
        fail("issue 112", `fixture ${fixture}: got ${JSON.stringify(seen)}`);
      }
    } catch (err) {
      fail("issue 112", `fixture ${fixture}: threw ${err.constructor.name}: ${err.message}`);
    }
  }
}

function checkWasiMemory() {
  for (const flags of [4, 5, 7]) {
    const max = flags & 1 ? 2 : null;
    const mod = makeFdWriteModule(1, 0, 0, 0, 0, {
      module: "wasi",
      name: "memory",
      flags,
      min: 1,
      max,
    });
    const info = inspectModule(mod);
    if (!info.memory || info.memory.flags !== flags || info.memory.min !== 1 || info.memory.max !== max) {
      fail("wasi.memory", `flags ${flags}: inspected ${JSON.stringify(info.memory)}`);
    }
    runExpectingExit("wasi.memory", mod, 0);
  }
}

function checkSectionBounds() {
  const truncated = [
    ["overrun", new Uint8Array([...HEADER, 5, 1, 1, 7, 4, 1, 1, 0x61, 0])],
    ["valid following section", new Uint8Array([...HEADER, 5, 1, 1, 0, 2, 1, 0x61])],
  ];
  for (let i = 0; i < 10; i++) {
    const tail = Array.from({ length: 1 + (nextByte() % 8) }, nextByte);
    truncated.push([`generated tail ${i}`, new Uint8Array([...HEADER, 5, 1, 1, ...tail])]);
  }
  for (const [fixture, bytes] of truncated) {
    try {
      const value = inspectModule(bytes);
      fail("issue 113", `${fixture}: expected truncation error, got ${JSON.stringify(value)}`);
    } catch (err) {
      if (!/truncated/.test(err.message)) {
        fail("issue 113", `${fixture}: unexpected error ${err.message}`);
      }
    }
  }
  const trailing = [
    ["memory section", bytesOf([HEADER, sec(5, [1, 0x04, 1, 0])])],
    ["import section", bytesOf([HEADER, sec(2, [0, 0])])],
    ["export section", bytesOf([HEADER, sec(7, [0, 0])])],
  ];
  for (let i = 0; i < 5; i++) {
    const extra = nextByte();
    trailing.push([
      `generated memory trailing ${i}`,
      bytesOf([HEADER, sec(5, [1, 0x04, 1, extra])]),
    ]);
  }
  for (const [fixture, bytes] of trailing) {
    try {
      const value = inspectModule(bytes);
      fail("trailing section bytes", `${fixture}: expected trailing error, got ${JSON.stringify(value)}`);
    } catch (err) {
      if (!/trailing/.test(err.message)) {
        fail("trailing section bytes", `${fixture}: unexpected error ${err.message}`);
      }
    }
  }
}

function checkUnsafeUleb() {
  const unsafeMin = [0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10];
  const cases = [
    ["min above max safe integer", bytesOf([HEADER, sec(5, [1, 0x04, ...unsafeMin])]), /safe integer/],
    ["overlong continuation", bytesOf([HEADER, sec(5, [1, 0x04, ...Array(10).fill(0x80), 0x01])]), /malformed LEB128/],
    ["value above u64", bytesOf([HEADER, sec(5, [1, 0x04, ...Array(9).fill(0x80), 0x02])]), /malformed LEB128/],
  ];
  for (const [fixture, bytes, pattern] of cases) {
    try {
      const value = inspectModule(bytes);
      fail("unsafe uleb", `${fixture}: accepted ${JSON.stringify(value)}`);
    } catch (err) {
      if (!pattern.test(err.message)) {
        fail("unsafe uleb", `${fixture}: unexpected error ${err.message}`);
      }
    }
  }
  const safeMin = 2 ** 48;
  const safe = bytesOf([HEADER, sec(5, [1, 0x04, ...lebU(safeMin)])]);
  try {
    const seen = inspectModule(safe).memory.min;
    if (seen !== safeMin) fail("unsafe uleb", `safe min 2^48: got ${seen}`);
  } catch (err) {
    fail("unsafe uleb", `safe min 2^48 threw ${err.message}`);
  }
}

function checkVersionHeader() {
  for (let pos = 0; pos < 8; pos++) {
    const bad = [...HEADER];
    bad[pos] ^= 0xff;
    try {
      const info = inspectModule(new Uint8Array(bad));
      fail("issue 113", `header byte ${pos}: accepted ${JSON.stringify(info)}`);
    } catch (err) {
      if (err.message !== HEADER_ERROR) {
        fail("issue 113", `header byte ${pos}: unexpected message ${err.message}`);
      }
    }
  }
  for (let len = 0; len < 8; len++) {
    try {
      inspectModule(new Uint8Array(HEADER.slice(0, len)));
      fail("issue 113", `short header ${len}: accepted`);
    } catch (err) {
      if (err.message !== HEADER_ERROR) {
        fail("issue 113", `short header ${len}: unexpected message ${err.message}`);
      }
    }
  }
  try {
    inspectModule(new Uint8Array(HEADER));
  } catch (err) {
    fail("issue 113", `valid header rejected: ${err.message}`);
  }
  for (let i = 0; i < 10; i++) {
    const version = [nextByte(), nextByte(), nextByte()];
    const bytes = new Uint8Array([...HEADER.slice(0, 5), ...version]);
    const valid = bytes[4] === 1 && bytes[5] === 0 && bytes[6] === 0 && bytes[7] === 0;
    try {
      const info = inspectModule(bytes);
      if (!valid) fail("issue 113", `generated version ${i}: accepted ${JSON.stringify(info)}`);
    } catch (err) {
      if (valid) {
        fail("issue 113", `generated version ${i}: rejected valid header: ${err.message}`);
      } else if (err.message !== HEADER_ERROR) {
        fail("issue 113", `generated version ${i}: unexpected message ${err.message}`);
      }
    }
  }
}

for (const expected of EXPECTED) {
  const { name } = expected;
  const sourcePath = path.join(root, "programs", `${name}.rt`);
  const modulePath = path.join(root, "modules", `${name}.wasm`);
  if (!fs.existsSync(sourcePath) || fs.readFileSync(sourcePath, "utf8").trim() === "") {
    fail(name, `missing or empty source ${path.relative(root, sourcePath)}`);
    continue;
  }
  if (!fs.existsSync(modulePath)) {
    fail(name, `missing module ${path.relative(root, modulePath)}`);
    continue;
  }
  const bytes = fs.readFileSync(modulePath);
  const before = failures.length;
  let memory = null;
  try {
    memory = inspectModule(bytes).memory;
  } catch (err) {
    fail(name, `cannot read memory section: ${err.message}`);
  }
  if (!memory || memory.flags === null) {
    fail(name, "missing memory section");
  } else if ((memory.flags & 0x04) === 0) {
    fail(name, `memory section is not memory64 (flags 0x${memory.flags.toString(16).padStart(2, "0")})`);
  } else if (memory.min < 1) {
    fail(name, `memory has no pages (min ${memory.min})`);
  }

  let module;
  try {
    module = new WebAssembly.Module(bytes);
  } catch (err) {
    fail(name, `not a valid WebAssembly module: ${err.message}`);
    continue;
  }
  const imported = WebAssembly.Module.imports(module);
  const exported = WebAssembly.Module.exports(module);
  const hasProcExit = imported.some(
    (item) => item.module === "wasi_snapshot_preview1" && item.name === "proc_exit" && item.kind === "function"
  );
  if (!hasProcExit) {
    fail(name, "missing import wasi_snapshot_preview1.proc_exit");
  }
  const exportNames = exported.map((item) => item.name);
  if (!exportNames.includes("_start")) fail(name, "missing export _start");
  if (!exportNames.includes("memory")) fail(name, "missing export memory");

  let result;
  try {
    result = runModule(bytes);
  } catch (err) {
    fail(name, `run failed: ${err.message}`);
    continue;
  }

  if ("status" in expected) {
    if (result.trap !== null) {
      fail(name, `expected exit ${expected.status}, but module trapped: ${result.trap}`);
      continue;
    }
    if (result.status !== expected.status) {
      fail(name, `expected exit ${expected.status}, got ${result.status}`);
      continue;
    }
  } else {
    if (result.trap === null) {
      fail(name, `expected trap status ${expected.trap}, got exit ${result.status}`);
      continue;
    }
    if (result.trapStatus !== expected.trap) {
      fail(name, `expected trap status ${expected.trap}, got ${result.trapStatus} (${result.trap})`);
      continue;
    }
  }

  if (failures.length === before) {
    const flags = `0x${memory.flags.toString(16).padStart(2, "0")}`;
    const outcome =
      result.trap === null
        ? `exit ${result.status}`
        : `trap status ${result.trapStatus} (${result.trap})`;
    console.log(
      `ok ${name}: ${bytes.length} bytes, memory64 flags ${flags}, ${memory.min} page, import wasi_snapshot_preview1.proc_exit, exports _start, memory, ${outcome}`
    );
  }
}

const regressionChecks = [
  ["issue 111 fd_write signed arguments", checkFdWriteSignedArguments],
  ["fd_write EBADF for a bad fd", checkFdWriteBadFd],
  ["issue 112 imported memory64", checkImportedMemory],
  ["wasi.memory import binding", checkWasiMemory],
  ["issue 113 section bounds", checkSectionBounds],
  ["unsafe uleb numbers", checkUnsafeUleb],
  ["issue 113 version header", checkVersionHeader],
];
for (const [name, run] of regressionChecks) {
  const before = failures.length;
  run();
  if (failures.length === before) console.log(`ok ${name}`);
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`FAIL ${failure}`);
  process.exit(1);
}
console.log(`all ${EXPECTED.length} wasm64 playground modules pass`);
