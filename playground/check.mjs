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
  const uleb = () => {
    let value = 0;
    let shift = 0;
    for (;;) {
      if (p >= bytes.length) throw new Error("truncated module");
      const b = bytes[p++];
      value += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) return value;
      shift += 7;
      if (shift > 49) throw new Error("malformed LEB128 value");
    }
  };
  while (p < bytes.length) {
    const id = bytes[p++];
    const size = uleb();
    const end = p + size;
    if (end > bytes.length) throw new Error("truncated section");
    if (id === 5) {
      const count = uleb();
      if (count !== 1) throw new Error(`expected one memory, found ${count}`);
      const flags = uleb();
      const min = uleb();
      let max = null;
      if (flags & 1) max = uleb();
      return { flags, min, max };
    }
    p = end;
  }
  return null;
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

if (failures.length > 0) {
  for (const failure of failures) console.error(`FAIL ${failure}`);
  process.exit(1);
}
console.log(`all ${EXPECTED.length} wasm64 playground modules pass`);
