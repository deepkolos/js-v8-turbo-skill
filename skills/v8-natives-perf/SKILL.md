---
name: v8-natives-perf
description: Diagnose and optimize JavaScript/TypeScript hot paths in Chromium or Node.js V8 using `--allow-natives-syntax`, `--trace-deopt-verbose`, and CDP V8 CPU Profiler. Use when investigating JS CPU regressions, unexpected user-code or math slowdowns, V8 hidden-class / elements-kind transitions, megamorphic inline caches, eager deopts, or per-frame GC churn in browser/WebGL/WASM host bridges or Node.js workloads.
---

# V8 Natives & Deopt Performance Optimization

Systematic workflow for finding and fixing hidden V8 JIT regressions (elements-kind transitions, megamorphic inline caches, closure/object-shape churn, eager deopts) in JavaScript/TypeScript hot paths while preserving strict functional and visual correctness.

## When to Use

- Hot-path JS/TS CPU regresses or lags behind a baseline implementation.
- Pure math, traversal, or data-processing code slows down unexpectedly after startup or after rendering/processing begins.
- Profiling browser render loops, WebGL/WebGPU/WASM host bridges, or Node.js hot paths for V8 JIT headroom.

## Mandatory Guardrails

1. **Measure final wins only on clean production builds with a real profiler** — e.g. CDP V8 CPU Profiler (`Profiler.start/stop`, 50µs sampling, real GPU for WebGL/WebGPU) or `node --cpu-prof`. Never report final numbers from `--allow-natives-syntax` or `--trace-deopt` runs; natives flags are strictly for diagnosis.
2. **Use ABBA rounds** (`baseline -> candidate -> candidate -> baseline`) at identical viewport/DPR or workload inputs after warmup to cancel thermal/background drift.
3. **Verify zero functional, visual, or WebGL regressions** after every optimization (unit/integration tests green, `gl.getError() === 0`, and visual diff / FLIP unchanged for graphics workloads).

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

Read `references/v8-patterns.md` for detailed failure signatures, V8 internals explanations, and proven fixes:

| Signal in Audit Output | Root Cause | Proven Fix |
| :--- | :--- | :--- |
| Numeric arrays (`Matrix4.elements`, `number[]`) transition `DBL_P -> OBJ_P` after warmup (~2× math slowdown) | Shared variable-index loop `for (i) c[i] = src[i]` mixing `Float32Array`, boxed JS arrays (`OBJ_P`), and `PACKED_DOUBLE_ELEMENTS` (`DBL_P`) | Split into monomorphic typed-array helper + constant-index unrolled JS-array helper |
| Repeated `MAGLEV deopt-eager: Insufficient type feedback` inside an inlined callback | Re-allocating callback/options literal `{ fn: () => ... }` on every hot call / frame | Hoist persistent callback object + reusable scratch records into the constructor |
| `wrong map` deopts + high self-time in hot loops / dispatchers | Polymorphic object shapes from conditional spreads `{ a, ...(b ? { b } : {}) }` or dynamic `obj[key]` property lookups | Fixed-shape objects with sentinel values (`-1` / `null`) in reusable pools + static-property branching |
| Per-item closure GC in hot traversal / visibility loops | Nested helper closures allocated inside per-element loops | Inline the common fast path directly in the loop (zero per-item closure creation) |
| `Insufficient type feedback for object literal` in hot helpers | Conditional spreads or fresh return objects per iteration | Reuse fixed-shape scratch objects and cached typed-array views per underlying `ArrayBuffer` |
| High O(N) cache validation / hook scan self-time every frame | Re-verifying unchanged structure or scanning empty hook lists per frame | O(1) epoch/version counter + precomputed boolean flags (`hasHooks`) |

### Step 3 — Bisect Unexplained Slowdowns with Natives Intrinsics

When the root cause is not immediately obvious from the summary audit:

1. **Step-bisect** using `%HasObjectElements` / `%HaveSameMap` / `%GetOptimizationStatus` between phases (e.g. `simulate()` vs `renderFrame()`, or pass-by-pass).
2. **Isolate feedback contamination**: run a clean 1M-iteration microbench of the suspect prototype method against a freshly constructed identical `new Function(...)` copy.
   - If the prototype method is ~2× slower than the identical fresh copy, the **method's V8 feedback vector or receiver elements-kind was poisoned**.
3. **Map verbose deopt sites back to source/bundle**: inspect `deoptimize at <file:line:col> inlined at <file:line:col>` in the deopt log and slice the target line around `col` (`lines[ln - 1].slice(col - 80, col + 120)`), or resolve with source maps.

### Step 4 — Verify Cleanly (No Natives Flags!)

1. Rebuild production artifacts and run type checks.
2. Run **clean ABBA CPU profiles** (WITHOUT `--allow-natives-syntax` or `--trace-deopt`) comparing baseline vs optimized candidate.
3. Verify correctness: full test suite green, zero runtime/WebGL errors, and visual parity checks where applicable.
