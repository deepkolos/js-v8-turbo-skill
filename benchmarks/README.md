# V8 Skill Benchmarks: Naive JS vs Skill-Optimized JS vs Rust WASM

Reproducible evaluation suite comparing three strictly equivalent implementations of the same algorithms (verified for exact / floating-point parity before timing):

1. **Naive JS** — Idiomatic JS that falls into a classic V8 JIT trap documented on [v8.dev/blog](https://v8.dev/blog).
2. **Skill-Optimized JS** — The same JS logic refactored using the rules and V8 natives diagnostics from [`skills/v8-natives-perf`](../skills/v8-natives-perf/SKILL.md).
3. **Rust WASM** — The exact same algorithm written in Rust (`wasm32-unknown-unknown`, `opt-level = 3`, `lto = true`, post-processed with `wasm-opt -O3`).

## Benchmark Cases & `v8.dev` References

| Case ID | V8 Blog / Origin | Naive JS Trap | Skill-Optimized JS Fix |
| :--- | :--- | :--- | :--- |
| `elements-kind-mat4` | [Elements kinds in V8](https://v8.dev/blog/elements-kinds) + `three.wasm` `Matrix4.elements` | Boxed `PACKED_ELEMENTS` arrays (`null`/mixed transitions) + generic variable-index 4×4 matrix loop | Unboxed `Float64Array` / `PACKED_DOUBLE_ELEMENTS` + constant-index unrolled 4×4 multiply |
| `megamorphic-shape-ic` | [Fast properties in V8](https://v8.dev/blog/fast-properties) + [Maglev](https://v8.dev/blog/maglev) | 8 distinct object literal shapes / key orders (>4-shape polymorphic IC limit → Megamorphic) | Single monomorphic `Particle` class (1 hidden class / Map across all 4,096 instances) |
| `holey-vs-packed-array` | [Elements kinds in V8](https://v8.dev/blog/elements-kinds) | `new Array(N)` + mixed sentinel → `HOLEY_ELEMENTS` with nullish/hole checks | Tightly bounded `PACKED_DOUBLE_ELEMENTS` array (`Array.from(src)`) with no holes |
| `dict-mode-draw-dispatch` | [Fast properties in V8](https://v8.dev/blog/fast-properties) + `three.wasm` `MonomorphicDrawItem` | `delete` transitions objects to Dictionary Mode (`SlowProperties`) + conditional spreads + dynamic `item[key]` | Fixed-shape `DrawItem` class with `-1` sentinels and direct named property access |
| `int32-smi-hash` | [Maglev](https://v8.dev/blog/maglev) + TurboFan Int32/Smi specialization | Per-round closure allocation + `Array.prototype.forEach` + manual 32-bit split multiply | Monomorphic indexed loop over `Int32Array` using `Math.imul` + `| 0` |

## Latest Measured Results

- **Environment:** Node `v22.23.2` | V8 `12.4.254.21-node.56` | `darwin-arm64` (`Apple M4 Max`)
- **Protocol:** Clean V8 (zero natives/deopt flags during measurement), 4 warmup runs, 8 balanced rounds × 5 reps (median `ms/call`). State resets happen outside the timed window.

| Case | Naive JS (ms) | Skill-Opt JS (ms) | Rust WASM (ms) | Opt JS / Naive | Rust WASM / Naive | Opt JS vs WASM |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `elements-kind-mat4` | 6.348 | 0.906 | 0.459 | **7.01×** | 13.82× | 1.97× of WASM |
| `megamorphic-shape-ic` | 11.757 | 0.785 | 0.574 | **14.98×** | 20.49× | 1.37× of WASM |
| `holey-vs-packed-array` | 3.740 | 1.285 | 1.031 | **2.91×** | 3.63× | 1.25× of WASM |
| `dict-mode-draw-dispatch` | 9.167 | 0.383 | 0.389 | **23.96×** | 23.59× | **1.02× faster JS** |
| `int32-smi-hash` | 6.569 | 2.484 | 2.509 | **2.64×** | 2.62× | **1.01× faster JS** |

### Key Takeaway

Before reaching for a Rust/WASM rewrite, fixing V8 JIT traps (`PACKED_ELEMENTS` contagion, Megamorphic ICs, Dictionary-mode objects, holey arrays, closure churn) already recovers **2.6× to 24×** speedup in pure JavaScript — bringing JS to **parity with Rust WASM** on integer hashing and fixed-shape record dispatch, and within **1.25×–1.97×** on tight floating-point batch math where Rust WASM's contiguous linear memory still holds an edge.

## Running Locally

```bash
# Run clean ABBA-balanced benchmark suite (uses prebuilt benchmarks/dist/bench.wasm)
node benchmarks/run-bench.mjs

# Run benchmarks + separate V8 natives / verbose deopt diagnostic subprocess
node benchmarks/run-bench.mjs --diagnose

# Audit the benchmark suite itself with the bundled skill script
node skills/v8-natives-perf/scripts/v8-audit.mjs \
  --node-entry=benchmarks/run-bench.mjs \
  --deopt-filter="naive|step|mix|mat4|bench|buildCase" \
  -- --rounds=2 --warmup=2 --reps=2

# Rebuild Rust WASM binary (requires rustup target add wasm32-unknown-unknown)
node benchmarks/build-wasm.mjs
```
