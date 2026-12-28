---
name: v8-natives-perf
description: Diagnose and optimize JavaScript/TypeScript hot paths in Chromium, Android WebView, or Node.js V8 using `--allow-natives-syntax`, `--trace-deopt-verbose`, and CDP V8 CPU Profiler. Use when investigating JS CPU regressions, unexpected math/parser slowdowns, V8 hidden-class / elements-kind transitions, transpiled `_defineProperty` constructor overhead, megamorphic inline caches, eager deopts, or per-frame GC churn in browser/WebGL/WASM host bridges or Node.js workloads.
---

# V8 Natives & Deopt Performance Optimization

Systematic workflow for finding and fixing hidden V8 JIT regressions (elements-kind transitions, field-representation deprecations, megamorphic inline caches, dictionary-mode objects, `_defineProperty` class-field overhead, closure/context-slot churn, eager deopts) in JavaScript/TypeScript hot paths while preserving strict functional and visual correctness.

## When to Use

- Hot-path JS/TS CPU regresses or lags behind a baseline implementation.
- Pure math, parser, serializer, or traversal code slows down unexpectedly after warmup or after rendering/processing begins.
- Profiling browser render loops, mobile WebViews, WebGL/WebGPU/WASM host bridges, or Node.js hot paths for V8 JIT headroom before considering a Rust/WASM rewrite.

## Mandatory Guardrails

1. **Measure final wins only on clean production builds with a real profiler** — e.g. CDP V8 CPU Profiler (`Profiler.start/stop`, 50µs sampling, real GPU for WebGL/WebGPU) or `node --cpu-prof`. Never report final numbers from `--allow-natives-syntax` or `--trace-deopt` runs; natives flags are strictly for diagnosis.
2. **Use ABBA rounds** (`baseline -> candidate -> candidate -> baseline`) at identical viewport/DPR or workload inputs after warmup to cancel thermal/background drift.
3. **Verify zero functional, visual, or WebGL regressions** after every optimization (full upstream test suite green, byte-for-byte output parity, `gl.getError() === 0`, and visual diff / FLIP unchanged for graphics workloads).

---

## Workflow

### Step 1 — Run the V8 Natives & Deopt Audit Script

Run the bundled audit script against a local HTTP URL (browser/Playwright mode) or a local Node.js entrypoint (Node mode):

```bash
# Browser / WebGL workload (requires playwright or @playwright/test resolvable from cwd or NODE_PATH)
node skills/v8-natives-perf/scripts/v8-audit.mjs \
  --url=http://127.0.0.1:4173/ \
  --warm-ms=3000 \
  --window-ms=3000 \
  --focus=render,renderScene,update

# Multiple pages from the same origin
node skills/v8-natives-perf/scripts/v8-audit.mjs \
  --origin=http://127.0.0.1:4173 \
  --paths=/case-a/,/case-b/ \
  --focus=render,renderScene,executeWasmFastBatch

# Node.js workload (no Playwright required)
node skills/v8-natives-perf/scripts/v8-audit.mjs \
  --node-entry=./bench.mjs \
  --deopt-filter="render|Matrix|Batch|Uniform|Parse|Encode"
```

In browser mode, it launches headless Chromium with:

```text
--enable-webgl --ignore-gpu-blocklist --no-sandbox
--js-flags=--allow-natives-syntax --trace-deopt --trace-deopt-verbose --redirect-code-traces --redirect-code-traces-to=<log>
```

(On macOS it also enables `--use-gl=angle --use-angle=metal`; override with `--angle=<backend>` or `--no-gpu-flags`.)

It outputs three diagnostic signals:
1. **Top Self-Time** from CDP V8 CPU Profiler (50µs) — both overall active CPU and focused call-stack time (when `--focus` is set).
2. **V8 Object & Array Internals** via natives intrinsics (when inspecting exposed scene/app globals or via `--inspect-expr`):
   - `%HasFastProperties(obj)` — detects dictionary-mode objects (`SlowProperties`).
   - `%HasDoubleElements(arr)` vs `%HasObjectElements(arr)` — detects `PACKED_DOUBLE_ELEMENTS -> PACKED_ELEMENTS` contagion on numeric JS arrays (such as `Matrix4.elements`).
   - `%HaveSameMap(a, b)` — counts distinct hidden classes (Maps) across homogeneous collections.
3. **Grouped Deopts** parsed from `--trace-deopt-verbose` with exact `line:col` and inlining caller site (`deoptimize at <callee> inlined at <caller>`).

### Step 2 — Match Symptoms to Known V8 Anti-Patterns

Read `references/v8-patterns.md` for full V8 internals explanations (grounded in `v8.dev/blog`), exact failure signatures, and proven fixes:

| Signal in Audit Output | Root Cause | Proven Fix |
| :--- | :--- | :--- |
| Numeric arrays (`Matrix4.elements`, `number[]`) transition `DBL_P -> OBJ_P` after warmup | Shared variable-index loop mixing `TypedArray`, boxed JS arrays (`OBJ_P`), and `PACKED_DOUBLE_ELEMENTS` (`DBL_P`), or `new Array(N)` sparse fill (`HOLEY_*`) | Split into monomorphic typed-array helper + constant-index unrolled JS-array helper; avoid holes & OOB reads |
| `wrong map` / `not a Smi` deopts on a single class (React FiberNode cliff) | Initializing numeric fields with `null`/`undefined` or mixing Smi (`0`) and Double (`NaN`/`0.5`) across instances, or adding properties after construction (breaking slack tracking) | Initialize all fields in constructor in fixed order with consistent types (`0` for Smi, `0.0`/`NaN` for float fields, `null` only for objects) |
| `_defineProperty` or `Object.defineProperty` high in constructor self-time | ES class fields transpiled to `_defineProperty` for ES2015–ES2021 targets, or per-instance `Object.defineProperty` for non-enumerable fields (e.g. AST `schema`) | Use `declare` + direct constructor assignments; use `#private` + prototype getter/setter for non-enumerable refs; avoid double field+constructor init |
| `%HasFastProperties(obj) === false` (`SlowProperties`) + `wrong map` deopts | `delete obj.prop` on hot objects, conditional spreads `{ a, ...(b ? { b } : {}) }` (>4 Maps → Megamorphic), or dynamic `obj[key]` lookups | Replace `delete` with sentinel values (`-1`/`null`) or fresh fixed-shape records; use static-property branching; use zero-alloc `for..in` + `hasOwn` instead of repeated `Object.keys().length` |
| Repeated `Insufficient type feedback` in callbacks / high GC churn | Re-allocating callback/options objects (`{ ...ctx }`, `.filter().find()`, nested closures) per frame/node, or changing types in a closure context slot (`Smi -> Int32 -> Double -> Other`) | Hoist persistent callback/scratch objects to constructor; save/restore mutable `ctx` fields via `try/finally`; keep closure/module numeric seeds strictly Int32 (`Math.imul`, `\| 0`) |
| High scanner / serializer self-time (`parse`, `lex`, `escapeHtml`, `JSON.stringify`, `process.env`) | Char-by-char `str += src[i]`, unguarded RegExps, `process.env` C++ interceptor inside loops, or `JSON.stringify` slow-path triggers (`replacer`/`space`/`.toJSON()`/indexed keys) | Use bulk `indexOf` + `substring`, 128-byte `Uint8Array` / first-char guards before RegExps, module-cached env booleans, and plain-object `JSON.stringify` fast path |
| High O(N) / O(N²) validation, traversal, or hook scan every frame/item | Re-verifying unchanged structure, fallback identity scans in `has()`, or calling full-tree `visit()` / `Matcher` when no custom hooks exist | O(1) epoch counters, direct `Map.has(mk)` for fresh keys, and precomputed boolean flags (`needsMatcher`, `hasHooks`) |

### Step 3 — Bisect Unexplained Slowdowns with Natives Intrinsics

When the root cause is not immediately obvious from the summary audit:

1. **Step-bisect** using `%HasObjectElements` / `%HaveSameMap` / `%HasFastProperties` / `%GetOptimizationStatus` between phases (e.g. `simulate()` vs `renderFrame()`, or `lex()` vs `parse()` vs `compose()`).
2. **Isolate feedback contamination**: run a clean 1M-iteration microbench of the suspect prototype method against a freshly constructed identical `new Function(...)` copy.
   - If the prototype method is ~2× slower than the identical fresh copy, the **method's V8 feedback vector or receiver elements-kind was poisoned**.
3. **Map verbose deopt sites back to source/bundle**: inspect `deoptimize at <file:line:col> inlined at <file:line:col>` in the deopt log and slice the target line around `col` (`lines[ln - 1].slice(col - 80, col + 120)`), or inspect IC / Map transitions with `--trace-ic` / `--trace-maps` (and `--log-function_events` for startup lazy-parse bottlenecks).

### Step 4 — Verify Cleanly (No Natives Flags!)

1. Rebuild production artifacts and run lint + type checks.
2. Run **clean ABBA CPU profiles** (WITHOUT `--allow-natives-syntax` or `--trace-deopt`) comparing baseline vs optimized candidate.
3. Verify correctness: full test suite green, byte-for-byte output parity, zero runtime/WebGL errors, and visual parity checks where applicable.
