# js-v8-turbo-skill

Agent skill for diagnosing and optimizing JavaScript/TypeScript hot paths in Chromium, Android WebView, and Node.js V8 using `--allow-natives-syntax`, `--trace-deopt-verbose`, and CDP V8 CPU Profiler.

Applied to [`@deepkolos/three.wasm`](https://github.com/deepkolos/three.wasm) (WebGL2/WASM Three.js renderer host bridge), and evaluated via reproducible patch case studies on pure-JS libraries (`eemeli/yaml`, `fast-xml-parser`, `markdown-it`).

**[Project Homepage & Intro Video (GitHub Pages)](https://deepkolos.github.io/js-v8-turbo-skill/)**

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

### Mobile Android System WebView (Physical Device)

- **Environment:** Android 16 · vivo V2520A (Snapdragon 8 Elite / SM8750, `arm64-v8a`) · Android System WebView `Chrome/134.0.6998.135` (8 balanced rounds × 20 reps, median `ms/call`)

| Case | Reference | Naive JS | Skill-Opt JS | Rust WASM | Opt JS / Naive | Opt JS vs WASM |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `elements-kind-mat4` | [v8.dev/blog/elements-kinds](https://v8.dev/blog/elements-kinds) | 8.418 ms | 1.175 ms | 0.823 ms | **7.16×** | 1.43× of WASM |
| `megamorphic-shape-ic` | [v8.dev/blog/fast-properties](https://v8.dev/blog/fast-properties) | 16.368 ms | 0.778 ms | 0.880 ms | **21.05×** | **1.13× faster JS** |
| `holey-vs-packed-array` | [v8.dev/blog/elements-kinds](https://v8.dev/blog/elements-kinds) | 4.953 ms | 1.755 ms | 1.585 ms | **2.82×** | 1.11× of WASM |
| `dict-mode-draw-dispatch` | [v8.dev/blog/fast-properties](https://v8.dev/blog/fast-properties) | 15.713 ms | 0.558 ms | 0.625 ms | **28.18×** | **1.12× faster JS** |
| `int32-smi-hash` | [v8.dev/blog/maglev](https://v8.dev/blog/maglev) | 17.935 ms | 2.360 ms | 2.358 ms | **7.60×** | **1.00× parity** |

### Desktop Node.js (Apple Silicon)

- **Environment:** Node `v22.23.2` (`V8 12.4`) · Apple M4 Max (`darwin-arm64`) (8 balanced rounds × 5 reps, median `ms/call`)

| Case | Reference | Naive JS | Skill-Opt JS | Rust WASM | Opt JS / Naive | Opt JS vs WASM |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `elements-kind-mat4` | [v8.dev/blog/elements-kinds](https://v8.dev/blog/elements-kinds) | 6.348 ms | 0.906 ms | 0.459 ms | **7.01×** | 1.97× of WASM |
| `megamorphic-shape-ic` | [v8.dev/blog/fast-properties](https://v8.dev/blog/fast-properties) | 11.757 ms | 0.785 ms | 0.574 ms | **14.98×** | 1.37× of WASM |
| `holey-vs-packed-array` | [v8.dev/blog/elements-kinds](https://v8.dev/blog/elements-kinds) | 3.740 ms | 1.285 ms | 1.031 ms | **2.91×** | 1.25× of WASM |
| `dict-mode-draw-dispatch` | [v8.dev/blog/fast-properties](https://v8.dev/blog/fast-properties) | 9.167 ms | 0.383 ms | 0.389 ms | **23.96×** | **1.02× faster JS** |
| `int32-smi-hash` | [v8.dev/blog/maglev](https://v8.dev/blog/maglev) | 6.569 ms | 2.484 ms | 2.509 ms | **2.64×** | **1.01× faster JS** |

Run locally (see [`benchmarks/README.md`](benchmarks/README.md) for Node.js & WebView instructions):

```bash
node benchmarks/run-bench.mjs --diagnose
```

## Real-World OSS Case Studies

### 1. `eemeli/yaml` (~316M npm downloads/week)

Applied `v8-natives-perf` to [`eemeli/yaml`](https://github.com/eemeli/yaml) (`528ef30d`), a CPU-intensive pure-JS YAML 1.2 parser/serializer whose JS object graph / AST / custom Schema hook architecture makes a WASM rewrite impractical. All **3,413 upstream tests** (including YAML 1.2 Test Suite & JSONTestSuite) and `eslint` pass with **0 errors / 0 warnings**.

Measured on **Node v22.23.2 (V8 12.4) / Apple M4 Max** (clean V8, 10 ABBA rounds, median `ms/call`):

| Workload | Baseline | Skill-Optimized | Speedup | Parity |
| :--- | ---: | ---: | ---: | :---: |
| `k8s-parseAll` (45 multi-doc K8s manifests) | 2.753 ms | 1.675 ms | **1.64×** | PASS |
| `openapi-parse` (Nested OpenAPI 3.1 spec) | 3.828 ms | 2.552 ms | **1.50×** | PASS |
| `lockfile-parse` (Large dependency map + flow) | 6.250 ms | 3.904 ms | **1.60×** | PASS |
| `ci-workflow-parse` (CI workflow + block scalars) | 0.978 ms | 0.630 ms | **1.55×** | PASS |
| `openapi-stringify` (JS object graph → YAML) | 4.258 ms | 1.460 ms | **2.92×** | PASS |

Full diagnostic breakdown, reproducible benchmark harness, and unified patch: [`case-studies/yaml-perf/README.md`](case-studies/yaml-perf/README.md).

### 2. `fast-xml-parser` (~104M npm downloads/week)

Applied `v8-natives-perf` to [`NaturalIntelligence/fast-xml-parser`](https://github.com/NaturalIntelligence/fast-xml-parser) (`v5.12.2`, `dc321739`), a pure-JS XML parser and validator that directly builds nested JS object graphs with custom hooks, path matchers, and entity decoders. Full TypeScript check, Webpack bundle build, and Jasmine specs (**343 specs**, including the 97.2 MB `large.xml` validation spec) pass with zero functional regressions.

Measured on **Node v22.23.2 (V8 12.4) / Apple M4 Max** (clean V8, 10 ABBA rounds, median `ms/call`):

| Workload | Baseline | Skill-Optimized | Speedup | Parity |
| :--- | ---: | ---: | ---: | :---: |
| `catalog-parse-attrs` (160 KB attribute-heavy catalog) | 7.085 ms | 2.790 ms | **2.54×** | PASS |
| `rss-parse-cdata` (140 KB RSS + CDATA + entities) | 3.271 ms | 1.163 ms | **2.81×** | PASS |
| `soap-parse-ns` (130 KB namespaced SOAP batch) | 5.634 ms | 2.005 ms | **2.81×** | PASS |
| `xml-validate` (160 KB `XMLValidator.validate`) | 2.968 ms | 1.333 ms | **2.23×** | PASS |

Full diagnostic breakdown, reproducible benchmark harness, and unified patch: [`case-studies/fast-xml-parser-perf/README.md`](case-studies/fast-xml-parser-perf/README.md).

### 3. `markdown-it` (~39.7M npm downloads/week)

Applied `v8-natives-perf` to [`markdown-it/markdown-it`](https://github.com/markdown-it/markdown-it) (`v15.2.2`, `afc279eb`), the pluggable CommonMark + GFM Markdown parser & HTML renderer whose mutable token streams, `Ruler` plugin chains, and custom renderer rules make a WASM rewrite impractical. Full upstream `npm test` (`eslint`, 4 Vite/Rolldown bundles, strict `tsc`, all **654 CommonMark 0.31.2 spec tests**, **343 markdown-it tests** including pathological speed tests) passes with **0 errors / 0 warnings**.

Measured on **Node v22.23.2 (V8 12.4) / Apple M4 Max** (clean V8, 10 ABBA rounds, median `ms/call`):

| Workload | Baseline | Skill-Optimized | Speedup | Parity |
| :--- | ---: | ---: | ---: | :---: |
| `tech-docs` (130 KB technical docs) | 3.600 ms | 2.126 ms | **1.69×** | PASS |
| `gfm-tables` (100 KB dense GFM tables, 900 cells) | 10.876 ms | 5.671 ms | **1.92×** | PASS |
| `blog-typogr-linkify` (110 KB prose + typographer + linkify) | 4.264 ms | 2.797 ms | **1.52×** | PASS |
| `chat-llm` (115 KB LLM chat Markdown) | 2.953 ms | 1.977 ms | **1.49×** | PASS |
| `commonmark-html-refs` (90 KB blockquotes + HTML + refs + entities) | 0.971 ms | 0.619 ms | **1.57×** | PASS |

Full diagnostic breakdown, reproducible benchmark harness, and unified patch: [`case-studies/markdown-it-perf/README.md`](case-studies/markdown-it-perf/README.md).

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
├── docs/
│   ├── index.html
│   └── assets/
│       ├── intro.mp4
│       ├── intro.webm
│       └── intro-poster.png
├── case-studies/
│   ├── fast-xml-parser-perf/
│   │   ├── README.md
│   │   ├── bench-fxp.mjs
│   │   └── fxp-v8-perf.patch
│   ├── markdown-it-perf/
│   │   ├── README.md
│   │   ├── bench-mdit.mjs
│   │   └── markdown-it-v8-perf.patch
│   └── yaml-perf/
│       ├── README.md
│       ├── bench-yaml.mjs
│       └── yaml-v8-perf.patch
├── benchmarks/
│   ├── README.md
│   ├── build-wasm.mjs
│   ├── run-bench.mjs
│   ├── serve-web.mjs
│   ├── cases/
│   │   └── index.mjs
│   ├── dist/
│   │   └── bench.wasm
│   ├── rust-wasm/
│   │   ├── Cargo.toml
│   │   └── src/lib.rs
│   └── web/
│       └── index.html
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
