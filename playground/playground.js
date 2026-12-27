"use strict";

const PROGRAMS = {
  hello: {
    blurb: "sum_to(8) + 14, with a loop, a direct call and strict overflow checks.",
  },
  fib: {
    blurb: "fib(10) with a while loop and i64 arithmetic.",
  },
  gcd: {
    blurb: "gcd(1071, 462) with remainder and a loop.",
  },
  squares: {
    blurb: "1² + 4 + ... + 36 = 91, with multiply and add overflow checks.",
  },
  overflow: {
    blurb: "i64::MAX + 1 traps through the checked add; the runner maps it to status 133.",
  },
};

const $ = (id) => document.getElementById(id);
const cache = new Map();
const pending = new Map();
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const leaveTokens = new WeakMap();
const swapTokens = new WeakMap();

let current = "hello";
let loadToken = 0;

function motionDelay(ms) {
  return reducedMotion.matches ? 0 : ms;
}

function enter(el) {
  leaveTokens.set(el, (leaveTokens.get(el) || 0) + 1);
  el.hidden = false;
  el.classList.remove("leaving");
  if (reducedMotion.matches) return;
  el.classList.remove("enter");
  void el.offsetWidth;
  el.classList.add("enter");
}

function leave(el) {
  if (el.hidden) return;
  const token = (leaveTokens.get(el) || 0) + 1;
  leaveTokens.set(el, token);
  el.classList.remove("enter");
  const finish = () => {
    if (leaveTokens.get(el) !== token) return;
    el.classList.remove("leaving");
    el.hidden = true;
  };
  if (reducedMotion.matches) {
    finish();
    return;
  }
  el.classList.add("leaving");
  window.setTimeout(finish, 160);
}

function swapText(el, text) {
  const token = (swapTokens.get(el) || 0) + 1;
  swapTokens.set(el, token);
  el.classList.add("swap-out");
  window.setTimeout(() => {
    if (swapTokens.get(el) !== token) return;
    el.textContent = text;
    el.classList.remove("swap-out");
  }, motionDelay(130));
}

function beginOutput() {
  const out = $("out");
  swapTokens.set(out, (swapTokens.get(out) || 0) + 1);
  out.classList.remove("swap-out");
  out.textContent = "";
}

function addLine(text) {
  const line = document.createElement("div");
  line.className = "line";
  line.textContent = text;
  $("out").appendChild(line);
}

function clearOutput() {
  const out = $("out");
  const token = (swapTokens.get(out) || 0) + 1;
  swapTokens.set(out, token);
  out.classList.add("swap-out");
  window.setTimeout(() => {
    if (swapTokens.get(out) !== token) return;
    out.textContent = "Press Run to execute the compiled module.";
    out.classList.remove("swap-out");
  }, motionDelay(130));
  leave($("result"));
  leave($("support"));
}

function showResult(bigText, tone, text) {
  $("big").textContent = bigText;
  $("big").className = "big " + tone;
  $("rtext").textContent = text;
  enter($("result"));
}

function showSupport() {
  enter($("support"));
}

function errorMessage(err) {
  return err && err.message ? err.message : String(err);
}

function hexFlags(flags) {
  return "0x" + flags.toString(16).padStart(2, "0");
}

function inspectModule(bytes) {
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
    throw new Error("not a WebAssembly module (missing magic or version 1)");
  }
  let p = 8;
  const decoder = new TextDecoder();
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
  const readName = (limit) => {
    const len = uleb(limit);
    if (p + len > limit) throw new Error("truncated name");
    const text = decoder.decode(bytes.subarray(p, p + len));
    p += len;
    return text;
  };
  const memory = { flags: null, min: null, max: null };
  const imports = [];
  const exports = [];
  while (p < bytes.length) {
    const id = bytes[p++];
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
    } else if (id === 7) {
      const count = uleb(end);
      for (let i = 0; i < count; i++) {
        const field = readName(end);
        byte(end);
        uleb(end);
        exports.push(field);
      }
    }
    p = end;
  }
  return { size: bytes.length, memory, imports, exports };
}

function showFacts(info) {
  const mem = info.memory;
  $("sizebadge").textContent = info.size + " bytes";
  const badge = $("membadge");
  if (mem && mem.flags !== null && (mem.flags & 0x04) !== 0) {
    badge.textContent = "memory64 · " + mem.min + (mem.min === 1 ? " page" : " pages");
    badge.className = "badge";
  } else if (mem && mem.flags !== null) {
    badge.textContent = "memory32 · flags " + hexFlags(mem.flags);
    badge.className = "badge warn";
  } else {
    badge.textContent = "no memory";
    badge.className = "badge warn";
  }
}

function describeModule(info) {
  const mem = info.memory;
  if (mem && mem.flags !== null) {
    const is64 = (mem.flags & 0x04) !== 0;
    const max = mem.max === null ? "" : ", max " + mem.max;
    addLine(
      "module: " +
        info.size +
        " bytes, memory flags " +
        hexFlags(mem.flags) +
        (is64 ? " (memory64)" : "") +
        ", " +
        mem.min +
        (mem.min === 1 ? " page" : " pages") +
        max
    );
  } else {
    addLine("module: " + info.size + " bytes, no memory section");
  }
  addLine(
    "imports: " +
      (info.imports.length ? info.imports.join(", ") : "none") +
      "; exports: " +
      (info.exports.length ? info.exports.join(", ") : "none")
  );
}

class WasiExit extends Error {
  constructor(code) {
    super("proc_exit(" + code + ")");
    this.code = code;
  }
}

function trapStatus(message) {
  return /unreachable/i.test(message) ? 132 : 133;
}

function trapLabel(status) {
  return status === 132 ? "panicked" : "ran out of room";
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
          const chunk = new Uint8Array(buffer, ptr, len);
          if (fd === 1 || fd === 2) {
            stdout += decoder.decode(chunk, { stream: true });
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
    trapStatus: trap === null ? null : trapStatus(trap),
    stdout,
  };
}

function handleRunError(err) {
  const name = err && err.name;
  const message = errorMessage(err);
  if (name === "CompileError" || name === "LinkError") {
    if (/unsafe-eval|Content Security Policy/i.test(message)) {
      addLine("error: WebAssembly compilation is blocked by the page security policy.");
      addLine("detail: " + message);
      showResult("error", "danger", "The page security policy blocked WebAssembly.");
      return;
    }
    addLine("error: this browser cannot compile the memory64 WebAssembly module.");
    addLine("needed: Chrome or Edge 133+, Firefox 134+, Safari or iOS 27.3+, Android WebView 133+.");
    addLine("detail: " + message);
    showSupport();
    showResult("error", "danger", "Memory64 WebAssembly did not compile in this browser.");
    return;
  }
  addLine("error: " + message);
  showResult("error", "danger", message);
}

async function loadProgram(key) {
  if (cache.has(key)) return cache.get(key);
  if (pending.has(key)) return pending.get(key);
  const load = (async () => {
    const [sourceResponse, moduleResponse] = await Promise.all([
      fetch("programs/" + key + ".rt"),
      fetch("modules/" + key + ".wasm"),
    ]);
    if (!sourceResponse.ok) {
      throw new Error("could not fetch programs/" + key + ".rt (HTTP " + sourceResponse.status + ")");
    }
    if (!moduleResponse.ok) {
      throw new Error("could not fetch modules/" + key + ".wasm (HTTP " + moduleResponse.status + ")");
    }
    const [source, buffer] = await Promise.all([sourceResponse.text(), moduleResponse.arrayBuffer()]);
    const bytes = new Uint8Array(buffer);
    const entry = { source, bytes, info: inspectModule(bytes) };
    cache.set(key, entry);
    return entry;
  })();
  pending.set(key, load);
  try {
    return await load;
  } finally {
    pending.delete(key);
  }
}

function setPressed(key) {
  for (const chip of document.querySelectorAll(".chip")) {
    chip.setAttribute("aria-pressed", chip.dataset.program === key ? "true" : "false");
  }
}

async function selectProgram(key) {
  if (!PROGRAMS[key]) return;
  current = key;
  setPressed(key);
  const token = ++loadToken;
  $("sourcetitle").textContent = key + ".rt";
  $("blurb").textContent = PROGRAMS[key].blurb;
  $("sizebadge").textContent = "loading…";
  $("membadge").textContent = "checking module";
  $("membadge").className = "badge";
  swapText($("source"), "Loading source…");
  clearOutput();
  try {
    const entry = await loadProgram(key);
    if (token !== loadToken) return;
    showFacts(entry.info);
    swapText($("source"), entry.source);
  } catch (err) {
    if (token !== loadToken) return;
    $("sizebadge").textContent = "unavailable";
    $("membadge").textContent = "module error";
    $("membadge").className = "badge warn";
    swapText($("source"), "Could not load this program.\n" + errorMessage(err));
  }
}

async function runCurrent() {
  const key = current;
  const runButton = $("run");
  runButton.disabled = true;
  leave($("result"));
  leave($("support"));
  beginOutput();
  addLine("$ run " + key + ".wasm");
  try {
    const entry = await loadProgram(key);
    if (key !== current) return;
    const info = entry.info;
    describeModule(info);
    if (!info.memory || info.memory.flags === null || (info.memory.flags & 0x04) === 0) {
      addLine("error: this module is not memory64.");
      showResult("error", "danger", "This module is not memory64, so the page does not run it.");
      return;
    }
    if (typeof WebAssembly !== "object" || typeof WebAssembly.Module !== "function") {
      addLine("error: WebAssembly is not available in this browser.");
      showSupport();
      showResult("error", "danger", "WebAssembly is not available in this browser.");
      return;
    }
    addLine("engine: compiling WebAssembly memory64 module");
    let result;
    try {
      result = runModule(entry.bytes);
    } catch (err) {
      handleRunError(err);
      return;
    }
    if (result.status !== null) {
      addLine("wasi proc_exit(" + result.status + ")");
      if (result.stdout) addLine("stdout: " + result.stdout.replace(/\n$/, ""));
      addLine("result: main returned " + result.status);
      showResult(
        "exit " + result.status,
        "ok",
        "The compiled wasm64 module ran in the browser and main returned " + result.status + "."
      );
    } else {
      addLine("trap: " + result.trap);
      addLine(
        "runner maps the trap to status " +
          result.trapStatus +
          " (" +
          trapLabel(result.trapStatus) +
          ")"
      );
      if (result.stdout) addLine("stdout: " + result.stdout.replace(/\n$/, ""));
      showResult(
        String(result.trapStatus),
        "warn",
        "Trap: " +
          result.trap +
          ". The runner maps it to status " +
          result.trapStatus +
          " (" +
          trapLabel(result.trapStatus) +
          ")."
      );
    }
  } catch (err) {
    if (key !== current) return;
    addLine("error: " + errorMessage(err));
    showResult("error", "danger", errorMessage(err));
  } finally {
    runButton.disabled = false;
  }
}

for (const chip of document.querySelectorAll(".chip")) {
  chip.addEventListener("click", () => selectProgram(chip.dataset.program));
}
$("run").addEventListener("click", runCurrent);
selectProgram("hello");
