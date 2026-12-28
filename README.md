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
