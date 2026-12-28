# js-v8-turbo-skill

Agent skill for diagnosing and optimizing JavaScript/TypeScript hot paths in Chromium and Node.js V8 using `--allow-natives-syntax`, `--trace-deopt-verbose`, and CDP V8 CPU Profiler.

Originally extracted and generalized from `@deepkolos/three.wasm` (`v8-natives-perf`) as a standalone open-source skill repository.

## Installation

Install with the [`skills`](https://github.com/vercel-labs/skills) CLI (compatible with Codex, Claude Code, Cursor, OpenCode, and other Agent Skills clients):

```bash
npx skills add deepkolos/js-v8-turbo-skill
```

Install globally across agents:

```bash
npx skills add deepkolos/js-v8-turbo-skill -g
```

List available skills in this repository:

```bash
npx skills add deepkolos/js-v8-turbo-skill --list
```

## Included Skills

| Skill | Path | Description |
| :--- | :--- | :--- |
| `v8-natives-perf` | `skills/v8-natives-perf` | Diagnose V8 hidden-class / elements-kind transitions (`PACKED_DOUBLE_ELEMENTS -> PACKED_ELEMENTS`), megamorphic inline caches, eager deopts, and per-frame GC churn in browser/WebGL/WASM host bridges and Node.js workloads. |

## Benchmarks: Naive JS vs Skill-Optimized JS vs Rust WASM

Built from classic V8 performance pitfalls documented on [v8.dev/blog](https://v8.dev/blog) (`elements-kinds`, `fast-properties`, `maglev`) and real renderer regressions. Every case verifies exact/floating-point output parity across all three variants.

Measured on **Node v22.23.2 (V8 12.4) / Apple M4 Max** (clean V8, zero natives flags, 8 balanced rounds × 5 reps, median `ms/call`):

| Case | Reference | Naive JS | Skill-Opt JS | Rust WASM | Opt JS / Naive | Opt JS vs WASM |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `elements-kind-mat4` | [v8.dev/blog/elements-kinds](https://v8.dev/blog/elements-kinds) | 6.348 ms | 0.906 ms | 0.459 ms | **7.01×** | 1.97× of WASM |
| `megamorphic-shape-ic` | [v8.dev/blog/fast-properties](https://v8.dev/blog/fast-properties) | 11.757 ms | 0.785 ms | 0.574 ms | **14.98×** | 1.37× of WASM |
| `holey-vs-packed-array` | [v8.dev/blog/elements-kinds](https://v8.dev/blog/elements-kinds) | 3.740 ms | 1.285 ms | 1.031 ms | **2.91×** | 1.25× of WASM |
| `dict-mode-draw-dispatch` | [v8.dev/blog/fast-properties](https://v8.dev/blog/fast-properties) | 9.167 ms | 0.383 ms | 0.389 ms | **23.96×** | **1.02× faster JS** |
| `int32-smi-hash` | [v8.dev/blog/maglev](https://v8.dev/blog/maglev) | 6.569 ms | 2.484 ms | 2.509 ms | **2.64×** | **1.01× faster JS** |

Run locally (see [`benchmarks/README.md`](benchmarks/README.md) for full details):

```bash
node benchmarks/run-bench.mjs --diagnose
```

## Quick Usage

### Browser / WebGL Audit (Playwright + CDP Profiler)

```bash
node skills/v8-natives-perf/scripts/v8-audit.mjs \
  --url=http://127.0.0.1:4173/ \
  --warm-ms=3000 \
  --window-ms=3000 \
  --focus=render,renderScene
```

### Node.js Audit (No Playwright Required)

```bash
node skills/v8-natives-perf/scripts/v8-audit.mjs \
  --node-entry=./bench.mjs
```

## Repository Structure

```text
.
├── LICENSE
├── README.md
├── benchmarks/
│   ├── README.md
│   ├── build-wasm.mjs
│   ├── run-bench.mjs
│   ├── cases/
│   │   └── index.mjs
│   ├── dist/
│   │   └── bench.wasm
│   └── rust-wasm/
│       ├── Cargo.toml
│       └── src/lib.rs
└── skills/
    └── v8-natives-perf/
        ├── SKILL.md
        ├── agents/
        │   └── openai.yaml
        ├── references/
        │   └── v8-patterns.md
        └── scripts/
            └── v8-audit.mjs
```

## License

MIT
