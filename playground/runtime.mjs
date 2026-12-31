const HEADER_ERROR = "not a WebAssembly module (missing magic or version 1)";
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const U64_MAX = 0xffffffffffffffffn;

export function inspectModule(bytes) {
  return parseModule(bytes).info;
}

function parseModule(bytes) {
  if (
    bytes.length < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d ||
    bytes[4] !== 0x01 ||
    bytes[5] !== 0x00 ||
    bytes[6] !== 0x00 ||
    bytes[7] !== 0x00
  ) {
    throw new Error(HEADER_ERROR);
  }
  let p = 8;
  const decoder = new TextDecoder();
  const uleb = (limit = bytes.length) => {
    let value = 0n;
    let shift = 0n;
    let continued = 0;
    for (;;) {
      if (p >= limit) throw new Error("truncated module");
      const b = bytes[p++];
      value |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      continued++;
      if (continued >= 10) throw new Error("malformed LEB128 value");
      shift += 7n;
    }
    if (value > U64_MAX) throw new Error("malformed LEB128 value");
    if (value > MAX_SAFE) throw new Error("LEB128 value is not a safe integer");
    return Number(value);
  };
  const byte = (limit) => {
    if (p >= limit) throw new Error("truncated module");
    return bytes[p++];
  };
  const readName = (limit) => {
    const len = uleb(limit);
    if (p + len > limit) throw new Error("truncated name");
    const text = decoder.decode(bytes.subarray(p, p + len));
    p += len;
    return text;
  };
  const memory = { flags: null, min: null, max: null };
  const memoryImports = [];
  const imports = [];
  const exports = [];
  while (p < bytes.length) {
    const id = byte(bytes.length);
    const size = uleb();
    const end = p + size;
    if (end > bytes.length) throw new Error("truncated section");
    if (id === 2) {
      const count = uleb(end);
      for (let i = 0; i < count; i++) {
        const module = readName(end);
        const field = readName(end);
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
          memory.flags = flags;
          memory.min = min;
          memory.max = max;
          memoryImports.push({ module, name: field, flags, min, max });
        } else if (kind === 3) {
          byte(end);
          byte(end);
        } else if (kind === 4) {
          uleb(end);
          uleb(end);
        } else {
          throw new Error("unknown import kind " + kind);
        }
        imports.push(module + "." + field);
      }
      if (p !== end) throw new Error("trailing bytes in section " + id);
    } else if (id === 5) {
      const count = uleb(end);
      if (count !== 1) throw new Error("expected one memory, found " + count);
      const flags = uleb(end);
      const min = uleb(end);
      let max = null;
      if (flags & 1) max = uleb(end);
      memory.flags = flags;
      memory.min = min;
      memory.max = max;
      if (p !== end) throw new Error("trailing bytes in section " + id);
    } else if (id === 7) {
      const count = uleb(end);
      for (let i = 0; i < count; i++) {
        const field = readName(end);
        byte(end);
        uleb(end);
        exports.push(field);
      }
      if (p !== end) throw new Error("trailing bytes in section " + id);
    }
    p = end;
  }
  return {
    info: { size: bytes.length, memory, imports, exports },
    memoryImports,
  };
}

export class WasiExit extends Error {
  constructor(code) {
    super("proc_exit(" + code + ")");
    this.code = code;
  }
}

export function createWasi() {
  const decoder = new TextDecoder();
  const wasi = {
    memory: null,
    stdout: "",
    proc_exit(code) {
      throw new WasiExit(Number(code) >>> 0);
    },
    fd_write(fd, iovs, iovsLen, nwritten) {
      fd >>>= 0;
      iovs >>>= 0;
      iovsLen >>>= 0;
      nwritten >>>= 0;
      if (fd !== 1 && fd !== 2) return 8;
      const memory = wasi.memory;
      if (!memory) return 21;
      const buffer = memory.buffer;
      const view = new DataView(buffer);
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const base = iovs + i * 8;
        if (base + 8 > buffer.byteLength) return 21;
        const ptr = view.getUint32(base, true);
        const len = view.getUint32(base + 4, true);
        if (ptr + len > buffer.byteLength) return 21;
        wasi.stdout += decoder.decode(new Uint8Array(buffer, ptr, len), { stream: true });
        total += len;
      }
      if (nwritten + 4 > buffer.byteLength) return 21;
      view.setUint32(nwritten, total, true);
      return 0;
    },
    finish() {
      wasi.stdout += decoder.decode();
      return wasi.stdout;
    },
  };
  return wasi;
}

function trapStatus(message) {
  return /unreachable/i.test(message) ? 132 : 133;
}

function memoryDescriptor(entry) {
  const descriptor = {};
  if (entry.flags & 0x04) {
    descriptor.address = "i64";
    descriptor.initial = BigInt(entry.min);
    if (entry.max !== null) descriptor.maximum = BigInt(entry.max);
  } else {
    descriptor.initial = entry.min;
    if (entry.max !== null) descriptor.maximum = entry.max;
  }
  if (entry.flags & 0x02) descriptor.shared = true;
  return descriptor;
}

export function runModule(bytes) {
  const { memoryImports } = parseModule(bytes);
  const wasi = createWasi();
  const imports = { wasi_snapshot_preview1: wasi };
  let importedMemory = null;
  for (const entry of memoryImports) {
    const memory = new WebAssembly.Memory(memoryDescriptor(entry));
    importedMemory = memory;
    if (!imports[entry.module]) imports[entry.module] = {};
    imports[entry.module][entry.name] = memory;
  }
  const module = new WebAssembly.Module(bytes);
  const instance = new WebAssembly.Instance(module, imports);
  const memory = instance.exports.memory || importedMemory || null;
  wasi.memory = memory;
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
  return {
    status,
    trap,
    trapStatus: trap === null ? null : trapStatus(trap),
    stdout: wasi.finish(),
  };
}
