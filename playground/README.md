# Rattle wasm64 playground

Static page that runs Rattle programs compiled to wasm64 (memory64) WebAssembly in the browser.
Only the compiled modules run in the tab. The Rattle compiler stays at build time.

## Files

| File | Contents |
|---|---|
| `index.html` | Page, program list and Content-Security-Policy meta tag |
| `playground.css` | Page styles |
| `playground.js` | Fetches sources and modules, shows module facts, imports `runtime.mjs` |
| `runtime.mjs` | Shared wasm module parser and WASI preview 1 shim for the page and the Node check |
| `programs/*.rt` | The five Rattle sources |
| `modules/*.wasm` | The five compiled wasm64 modules |
| `check.mjs` | Node 24 check with no packages |

## Publish

GitHub Actions deploys `playground/` to GitHub Pages when a push to `main` changes files under `playground/` through `.github/workflows/pages.yml`.
The workflow publishes the live page at `https://i098.github.io/rattle.wasm/`.
GitHub Pages uses GitHub Actions as its source and uploads only the `playground/` folder.

## Run locally

```sh
python3 -m http.server 8000 --directory playground
```

Open `http://127.0.0.1:8000/`. The page needs HTTP because it fetches the source and module files; `file://` does not allow those fetches.

## Programs

| Program | Source | Result |
|---|---|---|
| Hello 42 | `programs/hello.rt` | exit 42 |
| Fibonacci | `programs/fib.rt` | exit 55 |
| Euclid | `programs/gcd.rt` | exit 21 |
| Square sum | `programs/squares.rt` | exit 91 |
| Overflow trap | `programs/overflow.rt` | trap mapped to status 133 |

## Check the modules

```sh
node playground/check.mjs
```

The check needs Node 24 and no packages. It asserts that every module:

- has memory section flags `0x04` (memory64),
- imports `wasi_snapshot_preview1.proc_exit`,
- exports `_start` and `memory`,
- returns the expected exit status, or traps with the expected mapped status.

It also asserts that each source file exists beside its module in `programs/`.
GitHub Actions runs the check on every pull request through `.github/workflows/playground.yml`.

## How the page runs a module

The page fetches `modules/<name>.wasm` and `programs/<name>.rt`, reports the module size, memory flags, pages, imports and exports, then compiles the module with `WebAssembly.Module` and calls `_start`.
The WASI preview 1 shim supplies `proc_exit` and `fd_write`.
The `main` status reaches `proc_exit`; WASI preview 1 keeps 32-bit pointers and lengths in guest memory even in memory64 modules.

A trap maps the same way as the wasm64 test runner:

- `unreachable` maps to status 132 (panicked).
- every other trap maps to status 133 (ran out of room).

## Browser support

memory64 needs Chrome 133, Edge 133, Firefox 134, Safari 27.3, iOS Safari 27.3 or Android WebView 133.
The memory64 baseline is low since 2026-12-14.
When a module fails to compile with a compile error, the page shows these minimum versions.

## Rebuild the modules

Commit the compiled `.wasm` files with their sources, so the page needs no build step at view time.

Build each module from the repository root. The driver selects the wasm64 backend with `--target wasm64-wasi`. The harness path compiles a source with `rattle bodies`, then links it with the wasm64 runner harness `//tests/runner/wasm:wasm_fixtures` (built with Bazel from this tree). Create the output folder first; the harness writes several fixture modules into it.

```sh
RATTLE=rattle/build/rattle
WASM_FIXTURES=rattle/bazel-bin/tests/runner/wasm/wasm_fixtures
for name in hello fib gcd squares overflow; do
  "$RATTLE" bodies --crate-name "$name" --output "/tmp/$name.rtb" "playground/programs/$name.rt"
  mkdir -p "/tmp/out-$name"
  "$WASM_FIXTURES" "/tmp/out-$name" "/tmp/$name.rtb" "$name"
  cp "/tmp/out-$name/source.wasm" "playground/modules/$name.wasm"
done
```

Build each module with the driver instead:

```sh
for name in hello fib gcd squares overflow; do
  rattle/build/rattle build --target wasm64-wasi --crate-name "$name" --output "playground/modules/$name.wasm" "playground/programs/$name.rt"
done
```

Check the driver's `rattle build --help` for its final output flags, then re-run `node playground/check.mjs`.

## Content-Security-Policy

`index.html` sets this policy in a meta tag:

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'
```

All scripts and styles are same-origin files. `'wasm-unsafe-eval'` allows WebAssembly compilation, and `connect-src 'self'` allows fetching the local source and module files.
