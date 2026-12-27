#!/usr/bin/env node
// Checks the committed wasm64 modules that playground/index.html serves. Uses only Node 24 built-ins.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

const EXPECTED = [
  { name: "hello", status: 42 },
  { name: "fib", status: 55 },
  { name: "gcd", status: 21 },
  { name: "squares", status: 91 },
  { name: "overflow", trap: 133 },
];

class WasiExit extends Error {
  constructor(code) {
    super(`proc_exit(${code})`);
    this.code = code;
  }
}

function readMemory(bytes) {
  let p = 8;
  const uleb = (limit = bytes.length) => {
    let value = 0;
    let shift = 0;
    for (;;) {
      if (p >= limit) throw new Error("truncated module");
      const b = bytes[p++];
      value += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) return value;
      shift += 7;
      if (shift > 49) throw new Error("malformed LEB128 value");
    }
  };
  const byte = (limit) => {
    if (p >= limit) throw new Error("truncated module");
    return bytes[p++];
  };
  const skipName = (limit) => {
    const len = uleb(limit);
    if (p + len > limit) throw new Error("truncated name");
    p += len;
  };
  let memory = null;
  while (p < bytes.length) {
    const id = byte(bytes.length);
    const size = uleb();
    const end = p + size;
    if (end > bytes.length) throw new Error("truncated section");
    if (id === 2) {
      const count = uleb(end);
      for (let i = 0; i < count; i++) {
        skipName(end);
        skipName(end);
        const kind = byte(end);
        if (kind === 0) {
          uleb(end);
        } else if (kind === 1) {
          byte(end);
          const flags = uleb(end);
          uleb(end);
          if (flags & 1) uleb(end);
        } else if (kind === 2) {
          const flags = uleb(end);
          const min = uleb(end);
          let max = null;
          if (flags & 1) max = uleb(end);
          memory = { flags, min, max };
        } else if (kind === 3) {
          byte(end);
          byte(end);
        } else if (kind === 4) {
          uleb(end);
          uleb(end);
        } else {
          throw new Error(`unknown import kind ${kind}`);
        }
      }
    } else if (id === 5) {
      const count = uleb(end);
      if (count !== 1) throw new Error(`expected one memory, found ${count}`);
      const flags = uleb(end);
      const min = uleb(end);
      let max = null;
      if (flags & 1) max = uleb(end);
      memory = { flags, min, max };
    }
    p = end;
  }
  return memory;
}

function runModule(bytes) {
  let memory = null;
  const decoder = new TextDecoder();
  let stdout = "";
  // WASI preview 1 keeps 32-bit pointers and lengths in guest memory even in memory64 modules.
  const imports = {
    wasi_snapshot_preview1: {
      proc_exit(code) {
        throw new WasiExit(Number(code) >>> 0);
      },
      fd_write(fd, iovs, iovsLen, nwritten) {
        iovs >>>= 0;
        iovsLen >>>= 0;
        nwritten >>>= 0;
        if (!memory) return 8;
        const buffer = memory.buffer;
        const view = new DataView(buffer);
        let total = 0;
        for (let i = 0; i < iovsLen; i++) {
          const base = iovs + i * 8;
          if (base + 8 > buffer.byteLength) return 21;
          const ptr = view.getUint32(base, true);
          const len = view.getUint32(base + 4, true);
          if (ptr + len > buffer.byteLength) return 21;
          if (fd === 1 || fd === 2) {
            stdout += decoder.decode(new Uint8Array(buffer, ptr, len), { stream: true });
          }
          total += len;
        }
        if (nwritten + 4 > buffer.byteLength) return 21;
        view.setUint32(nwritten, total, true);
        return 0;
      },
    },
  };
  const module = new WebAssembly.Module(bytes);
  const instance = new WebAssembly.Instance(module, imports);
  memory = instance.exports.memory || null;
  if (typeof instance.exports._start !== "function") {
    throw new Error("module has no _start export");
  }
  let status = null;
  let trap = null;
  try {
    instance.exports._start();
  } catch (err) {
    if (err instanceof WasiExit) {
      status = err.code;
    } else if (err instanceof WebAssembly.RuntimeError) {
      trap = err.message || String(err);
    } else {
      throw err;
    }
  }
  if (status === null && trap === null) status = 0;
  stdout += decoder.decode();
  return {
    status,
    trap,
    trapStatus: trap === null ? null : /unreachable/i.test(trap) ? 132 : 133,
    stdout,
  };
}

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

function loadPlayground() {
  const source = fs.readFileSync(path.join(root, "playground.js"), "utf8");
  const stub = `
const document = { getElementById: () => ({ addEventListener(){}, setAttribute(){}, classList: { add(){}, remove(){} }, hidden: false, textContent: "" }), querySelectorAll: () => [] };
const window = { matchMedia: () => ({ matches: false }), setTimeout };
const fetch = async () => { throw new Error("no fetch"); };
`;
  return new Function(
    stub + source.replace(/selectProgram\("hello"\);/, "return { inspectModule, runModule };")
  )();
}

function checkFdWriteSignedArguments(playground) {
  const sec = (id, data) => [id, data.length, ...data];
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
  const makeMod = (fd, iovs, iovsLen, nwritten) => {
    const body = [
      0,
      0x41, ...encS(fd),
      0x41, ...encS(iovs),
      0x41, ...encS(iovsLen),
      0x41, ...encS(nwritten),
      0x10, 0,
      0x41, 21, 0x47, 0x04, 0x40, 0x00, 0x0b,
      0x0b,
    ];
    return new Uint8Array([
      0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
      ...sec(1, [2, 0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f, 0x60, 0, 0]),
      ...sec(2, [1, 22, ...Buffer.from("wasi_snapshot_preview1"), 8, ...Buffer.from("fd_write"), 0, 0]),
      ...sec(3, [1, 1]),
      ...sec(5, [1, 0x04, 1]),
      ...sec(7, [2, 6, ...Buffer.from("_start"), 0, 1, 6, ...Buffer.from("memory"), 2, 0]),
      ...sec(10, [1, body.length, ...body]),
    ]);
  };
  const cases = [
    ["negative iovs", makeMod(1, -4, 1, 0)],
    ["negative nwritten", makeMod(1, 0, 0, -1)],
    ["negative iovsLen", makeMod(1, 0, -1, 0)],
  ];
  for (let i = 0; i < 5; i++) {
    cases.push([`generated negative iovs ${i}`, makeMod(1, negativeI32(), 1, 0)]);
    cases.push([`generated negative nwritten ${i}`, makeMod(1, 0, 0, negativeI32())]);
    cases.push([`generated negative iovsLen ${i}`, makeMod(1, 0, negativeI32(), 0)]);
  }
  for (const [runner, run] of [
    ["playground.runModule", playground.runModule],
    ["check.runModule", runModule],
  ]) {
    for (const [name, module] of cases) {
      try {
        const result = run(module);
        if (result.trap !== null) {
          fail("issue 111", `${runner} ${name}: expected errno 21, trapped ${result.trap}`);
        } else if (result.status !== 0) {
          fail("issue 111", `${runner} ${name}: expected no exit, got status ${result.status}`);
        }
      } catch (err) {
        fail("issue 111", `${runner} ${name}: threw ${err.constructor.name}: ${err.message}`);
      }
    }
  }
}

function checkImportedMemory(playground) {
  const header = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  const importMemory = (flags, min, max) => {
    const imp = [
      1,
      4, ...Buffer.from("wasi"),
      6, ...Buffer.from("memory"),
      2, flags, min,
      ...(flags & 1 ? [max] : []),
    ];
    return new Uint8Array([...header, 2, imp.length, ...imp]);
  };
  const fixtures = [["issue case", 7, 1, 2]];
  for (let i = 0; i < 10; i++) {
    const flags = [0, 1, 4, 5][i % 4];
    const min = nextByte() % 4;
    const max = min + (nextByte() % 4);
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
    for (const [label, read] of [
      ["playground.inspectModule", () => playground.inspectModule(mod).memory],
      ["check.readMemory", () => readMemory(mod)],
    ]) {
      try {
        const memory = read();
        const wantMax = flags & 1 ? max : null;
        if (!memory || memory.flags !== flags || memory.min !== min || memory.max !== wantMax) {
          fail("issue 112", `${label} ${fixture}: got ${JSON.stringify(memory)}`);
        }
      } catch (err) {
        fail("issue 112", `${label} ${fixture}: threw ${err.constructor.name}: ${err.message}`);
      }
    }
  }
}

function checkSectionBounds(playground) {
  const header = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  const fixtures = [
    ["overrun", new Uint8Array([...header, 5, 1, 1, 7, 4, 1, 1, 0x61, 0])],
    ["valid following section", new Uint8Array([...header, 5, 1, 1, 0, 2, 1, 0x61])],
  ];
  for (let i = 0; i < 10; i++) {
    const tail = Array.from({ length: 1 + (nextByte() % 8) }, nextByte);
    fixtures.push([`generated tail ${i}`, new Uint8Array([...header, 5, 1, 1, ...tail])]);
  }
  for (const [fixture, bytes] of fixtures) {
    for (const [label, read] of [
      ["check.readMemory", () => readMemory(bytes)],
      ["playground.inspectModule", () => playground.inspectModule(bytes)],
    ]) {
      try {
        const value = read();
        fail("issue 113", `${label} ${fixture}: expected truncation error, got ${JSON.stringify(value)}`);
      } catch (err) {
        if (!/truncated/.test(err.message)) {
          fail("issue 113", `${label} ${fixture}: unexpected error ${err.message}`);
        }
      }
    }
  }
}

function checkVersionHeader(playground) {
  const header = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  const cases = [];
  for (const pos of [5, 6, 7]) {
    const bad = [...header];
    bad[pos] = 0xff;
    cases.push([`version byte ${pos}`, bad]);
  }
  for (let i = 0; i < 10; i++) {
    const version = [nextByte(), nextByte(), nextByte()];
    cases.push([`generated version ${i}`, [...header.slice(0, 5), ...version]]);
  }
  for (const [fixture, bytes] of cases) {
    const valid = bytes[4] === 1 && bytes[5] === 0 && bytes[6] === 0 && bytes[7] === 0;
    try {
      const info = playground.inspectModule(new Uint8Array(bytes));
      if (!valid) fail("issue 113", `${fixture}: accepted ${JSON.stringify(info)}`);
    } catch (err) {
      if (valid) {
        fail("issue 113", `${fixture}: rejected valid header: ${err.message}`);
      } else if (err.message !== "not a WebAssembly module (missing magic or version 1)") {
        fail("issue 113", `${fixture}: unexpected message ${err.message}`);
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
    memory = readMemory(bytes);
  } catch (err) {
    fail(name, `cannot read memory section: ${err.message}`);
  }
  if (!memory) {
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

const playground = loadPlayground();
const regressionChecks = [
  ["issue 111 fd_write signed arguments", () => checkFdWriteSignedArguments(playground)],
  ["issue 112 imported memory64", () => checkImportedMemory(playground)],
  ["issue 113 section bounds", () => checkSectionBounds(playground)],
  ["issue 113 version header", () => checkVersionHeader(playground)],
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
