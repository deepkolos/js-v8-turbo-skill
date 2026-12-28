# Real-World Case Study: Optimizing `eemeli/yaml` (~316M npm downloads/week)

Applying the [`v8-natives-perf`](../../skills/v8-natives-perf/SKILL.md) skill workflow to [`eemeli/yaml`](https://github.com/eemeli/yaml) (commit `528ef30d`, `3.0.0-2`), a widely used, CPU-intensive pure-JS YAML 1.2 parser & serializer that is **poorly suited for a WebAssembly rewrite** because its inputs/outputs are deeply nested JS object graphs, AST/CST nodes, custom JS Schema/Tag hooks, revivers, and replacers.

## Verification Gate

Every single optimization passed the full upstream verification suite with zero regressions:
- `npm run lint` (`eslint src/`): **0 errors, 0 warnings**
- `npm run test:all` (including **YAML 1.2 Test Suite** & **JSONTestSuite** on both TypeScript source and bundled `dist/` + full `tsc` type checks): **24 / 24 test files passed, 3,413 passed (11 upstream skipped), 0 failed**
- Byte-for-byte / JSON-serialized output parity verified on all 5 production YAML workloads before timing.

## Measured Performance Results (Clean V8 ABBA)

- **Environment:** Node `v22.23.2` (`V8 12.4.254.21-node.56`) · Apple M4 Max (`darwin-arm64`)
- **Protocol:** Clean V8 (zero natives/deopt flags), 4 warmups, 10 ABBA rounds (`base-cand-cand-base` / `cand-base-base-cand`), median `ms/call` on production `rolldown` bundles.

| Workload | Description | Baseline (ms) | Optimized (ms) | Speedup | Parity |
| :--- | :--- | ---: | ---: | ---: | :---: |
| `k8s-parseAll` | Multi-doc Kubernetes manifests (~42 KB JS, 45 docs) | 2.753 | 1.675 | **1.64×** | PASS |
| `openapi-parse` | Nested OpenAPI 3.1 API specification (~52 KB JS) | 3.828 | 2.552 | **1.50×** | PASS |
| `lockfile-parse` | Large dependency lockfile map + flow collections (~88 KB JS) | 6.250 | 3.904 | **1.60×** | PASS |
| `ci-workflow-parse` | CI workflow with multiline block scalars (`\|`, `>`) (~31 KB JS) | 0.978 | 0.630 | **1.55×** | PASS |
| `openapi-stringify` | Serializing the parsed OpenAPI JS object graph back to YAML | 4.258 | 1.460 | **2.92×** | PASS |

## V8 Diagnostic Signals Before vs After (`v8-audit.mjs`)

| Metric | Baseline (`528ef30d`) | Optimized |
| :--- | ---: | ---: |
| Dictionary-mode (`SlowProperties`) CST/AST objects (`%HasFastProperties === false`) | **160** (all flow-seq `CollectionItem`s) | **0** |
| Hot `lex()` / `parse()` TurboFan eager deopts (`Insufficient type feedback`) | **45×** (`23× lex` + `22× parse`) | **0×** |
| OOB `peek()` / `not a Smi` `continueScalar` deopts | Present | **0×** |
| Total Audit Wall / Active CPU (`--single`) | 440.8 ms / 414.8 ms | **342.2 ms / 315.3 ms** |

## Root Causes Found & Fixes Applied

1. **Dictionary-Mode CST Objects via `delete` (`src/parse/parser.ts`)**
   - *Signal:* `%HasFastProperties(obj)` flagged **160 dictionary-mode objects** in a single OpenAPI parse, caused by `delete it.key; delete it.sep` in `fixFlowSeqItems` and `delete scalar.end` in `Parser.scalar()`.
   - *Fix:* Replace in-place property deletion with fresh fixed-shape fast-property objects; replace `Array.prototype.push.apply` with indexed loops; make `peek(n)` bounds-checked to eliminate OOB deopts.

2. **Double Allocation & Per-Instance `Object.defineProperty` on AST Collections (`src/nodes/YAMLMap.ts`, `YAMLSeq.ts`, `YAMLSet.ts`)**
   - *Signal:* High self-time in `YAMLMap` constructor and GC. Every `YAMLMap` allocated `values = new Map()` twice (class field initializer + constructor) and called `Object.defineProperty(this, 'schema', ...)` on every instance.
   - *Fix:* Back `schema` with an ES private field `#schema` + prototype getter/setter (preserves non-enumerability and `Object.keys` / `toEqual` behavior with zero `Object.defineProperty` calls) and allocate `values` once.

3. **Hidden $O(N^2)$ Duplicate-Key Scan in `resolveBlockMap` (`src/compose/resolve-block-map.ts`)**
   - *Signal:* `YAMLMap.has(keyNode)` fell back to scanning all existing `map.values` by object identity whenever `keyNode` was a `Node` not yet in the map — which is *always* true for freshly composed keys, turning $N$-key block maps (like lockfiles) into $O(N^2)$ scans.
   - *Fix:* Compute `mk = ctx.schema.mapKey(keyNode)` once, check `map.values.has(mk)` in $O(1)$, and insert directly via `map.values.set(mk, pair)` when non-duplicate.

4. **Streaming Lexer → Parser Without Intermediate 23k-Element Array (`src/parse/lexer.ts`, `src/parse/parser.ts`, `src/parse/cst.ts`)**
   - *Signal:* `23× lex` + `22× parse` eager TurboFan deopts plus heavy GC from allocating a full `string[]` of tens of thousands of lexemes before parsing.
   - *Fix:* Added monomorphic `lexInto(source, parser)` streaming with Smi state codes (`0|1|2`), first-char fast guards before sticky RegExps (`indicator`, `docMarker`), integer `charCodeAt` jump table in `tokenType()`, pre-cached indentation space strings, and zero-substring newline scanning in `quotedScalar`.

5. **Eliminating Per-Node Options/Closure Allocations in Composer (`src/compose/resolve-props.ts`, `compose-scalar.ts`, `resolve-flow-scalar.ts`)**
   - *Signal:* Every map key & value allocated a fresh `{ indicator, next, offset, ... }` options object for `resolveProps`, closure callbacks for `schemaTags.find(...)` and `_onError`, and scanned all 8 core scalar regexes on plain strings.
   - *Fix:* Positional `resolvePropsFast(...)` with 1/2/3-token whitespace/indicator fast paths; WeakMap-cached scalar tag list with O(1) first-char guard for standard YAML 1.2 Core schema; direct slice fast path for plain/simple quoted strings.

6. **Eliminating Wasted Full-AST `visit()` & Allocation Churn in `stringify` (`src/doc/directives.ts`, `src/stringify/*`, `src/doc/NodeCreator.ts`)**
   - *Signal:* `Directives.prototype.toString(doc)` ran a full-tree `visit(doc.value, ...)` (allocating `[...path, node]` and `Array.from(map.values)` at every collection!) even when only the default `!!` tag existed, discarding the result. `stringifyPair`, `string.stringify`, `getTagObject`, and `plainString` also allocated spreads (`{ ...ctx }`), `.filter().find()` arrays, and 4–6 closures per key-value pair.
   - *Fix:* Skip `visit()` when no custom `%TAG` prefixes exist; save/restore mutable fields on `ctx` via `try/finally`; replace `.filter().find()` with single-pass loops and WeakMap-cached fast tag lookup; replace Unicode control-char regex with an ASCII fast scan.

## Reproducing Locally

```bash
# 1. Clone upstream yaml at the exact baseline commit
git clone https://github.com/eemeli/yaml.git /tmp/yaml-repro
cd /tmp/yaml-repro
git checkout 528ef30d6ded4bd9f2c3521b670eb2b29d503c5c
git submodule update --init --depth 1
npm install && npm run build
cp -R dist /tmp/yaml-baseline-dist

# 2. Apply the optimization patch, verify full test suite + lint, and build
git apply /path/to/js-v8-turbo-skill/case-studies/yaml-perf/yaml-v8-perf.patch
npm run lint && npm run test:all

# 3. Run clean ABBA benchmark
node /path/to/js-v8-turbo-skill/case-studies/yaml-perf/bench-yaml.mjs \
  --baseline=/tmp/yaml-baseline-dist/index.js \
  --candidate=/tmp/yaml-repro/dist/index.js \
  --rounds=10 --warmup=4
```
