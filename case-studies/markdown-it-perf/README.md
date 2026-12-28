# Real-World Case Study: Optimizing `markdown-it` (~39.7M npm downloads/week)

Applying the [`v8-natives-perf`](../../skills/v8-natives-perf/SKILL.md) skill workflow to [`markdown-it/markdown-it`](https://github.com/markdown-it/markdown-it) (`v15.2.2`, commit `afc279eb`), the de-facto standard pluggable CommonMark + GFM Markdown parser & HTML renderer in JavaScript. Because `markdown-it` is built around mutable JS `StateBlock`/`StateInline`/`Token` streams, extensible `Ruler` plugin chains, and custom JS renderer rules, it is **poorly suited for a WebAssembly rewrite** — yet responds strongly to V8 JIT optimization.

## Verification Gate

The full upstream `npm test` gate passes with **zero errors and zero warnings**:
- `npm run lint` (`eslint .`): **0 errors, 0 warnings**
- `npm run build` (Vite/Rolldown CJS, ESM, Browser UMD & ESM bundles + `.d.mts`/`.d.cts`): **PASS**
- `npm run type-check` (`tsc --noEmit` + strict build typings): **PASS**
- `npm run test:cmspec` (Full **CommonMark 0.31.2 specification suite**, 654 tests): **PASS**
- `npm run test:markdown-it` (**343 tests / 27 suites**, including GFM, typographer, linkify, Ruler, Token, and the **Pathological ReDoS / quadratic speed suite**, whose runtime also dropped from **5.49s → 4.31s**): **PASS**
- `npm run test:build` (CJS bundle verification): **PASS**
- Byte-for-byte HTML output parity verified across all 5 production Markdown workloads before timing.

## Measured Performance Results (Clean V8 ABBA)

- **Environment:** Node `v22.23.2` (`V8 12.4.254.21-node.56`) · Apple M4 Max (`darwin-arm64`)
- **Protocol:** Clean V8 (zero natives/deopt flags), 4 warmups, 10 ABBA rounds (`base-cand-cand-base` / `cand-base-base-cand`), median `ms/call` on production ESM bundles (`dist/markdown-it.mjs`).

| Workload | Description | Baseline (ms) | Optimized (ms) | Speedup | Parity |
| :--- | :--- | ---: | ---: | ---: | :---: |
| `tech-docs` | Technical documentation (130 KB: headings, fences, links, lists, code) | 3.600 | 2.126 | **1.69×** | PASS |
| `gfm-tables` | Dense GFM tables + strikethrough + links (100 KB, 900 cells) | 10.876 | 5.671 | **1.92×** | PASS |
| `blog-typogr-linkify` | Long-form prose with `typographer: true` + `linkify: true` (110 KB) | 4.264 | 2.797 | **1.52×** | PASS |
| `chat-llm` | LLM streaming-style Markdown replies (115 KB) | 2.953 | 1.977 | **1.49×** | PASS |
| `commonmark-html-refs` | Blockquotes, inline/block HTML, ref links & entities (90 KB) | 0.971 | 0.619 | **1.57×** | PASS |

## V8 Diagnostic Signals Before vs After (`v8-audit.mjs`)

| Metric | Baseline (`afc279eb`) | Optimized |
| :--- | ---: | ---: |
| `_defineProperty` self-time in hot constructors (`StateInline`/`StateBlock`) | **18.5 ms** (57 call sites in bundle) | **0 ms** (0 in hot constructors) |
| `StateBlock` constructor self-time & eager deopts | **26.5 ms** / `3× eager deopt` | Eliminated from top 25 |
| `backtick` / `buildLastRuns` / `escapedSplit` OOB deopts | Present (`3× out of bounds`) | **0×** |
| Total Audit Wall / Active CPU (`--single`) | 726.3 ms / 697.0 ms | **515.0 ms / 486.5 ms** |

## Root Causes Found & Fixes Applied

1. **Class Field `_defineProperty` Tax in `StateInline` & `StateBlock` (`state_inline.ts`, `state_block.ts`, `state_core.ts`, `renderer.ts`, `ruler.ts`, `parser_*.ts`)**
   - *Signal:* `Token` already had a comment warning *"Init fields in constructor, because class fields are transpiled to slow defineProperty calls"* — yet `StateInline` (13 fields, instantiated on every paragraph & table cell!), `StateBlock` (14 fields), `StateCore`, `Renderer`, `Ruler`, and `Parser*` still used ES class fields. Vite/OXC targeting `es2018` transpiled all of them to `_defineProperty(this, ...)`, costing **18.5 ms self-time** + **22.5 ms in `StateInline`**, plus `tokens_meta = Array(outTokens.length)` created a `HOLEY_SMI_ELEMENTS` array even when empty.
   - *Fix:* Converted hot class fields to `declare` + direct constructor assignments (preserving identical own properties and order), and initialized empty `tokens_meta` as `[]`.

2. **Char-Code Indexed Inline Rule Dispatch + Plain-Text Fast Path (`parser_inline.ts`, `rules_inline/text.ts`)**
   - *Signal:* On every inline terminator character (`` ` ``, `*`, `_`, `[`, `<`, `&`, `~`, `\n`, `:`, etc.), `ParserInline.tokenize()` linearly invoked up to 12 rule functions even though only 1–2 built-in rules can ever match that leading character. And plain table cells (`"PASS"`, `"10.42 ms"`) still allocated `StateInline`, `cache`, `backticks`, `delimiters`, `_prev_delimiters`, and `tokens_meta`.
   - *Fix:* Built a lazily cached 128-entry ASCII char-code dispatch table (`byChar[ch]`) keyed by `ruler.getRules('')` reference identity (any custom plugin rule automatically joins every bucket in exact priority order, guaranteeing 100% plugin compatibility). Added a zero-`StateInline` plain-text fast path for terminator-free strings when only built-in rules are active, and replaced `text.ts`'s 23-case `switch` with a 128-byte `Uint8Array` lookup table.

3. **Unconditional `mdurl.parse` + `punycode` on Clean ASCII URLs (`markdownit.ts`)**
   - *Signal:* `Url.parse` (21.1 ms) + `mapDomain` (19.1 ms) consumed **~40 ms** re-parsing, punycode-mapping, encoding 5 components, and re-formatting clean ASCII URLs like `https://docs.example.com/api/stage-1`.
   - *Fix:* Added a 128-byte `SAFE_ASCII_URL` lookup fast path in `normalizeLink` and `normalizeLinkText` (also checking for `xn--` punycode prefixes in `normalizeLinkText`), falling back to `mdurl` + `punycode` for any percent-encoded, non-ASCII, or special character URL.

4. **Single-Pass CharCode `escapeHtml` & Inlined Hot Renderer Paths (`common/utils.ts`, `renderer.ts`)**
   - *Signal:* `escapeHtml` ran two RegExps (`test` + `replace` callback + object lookup) on every text/code/attribute string; `renderInline` did double `rules[type]` lookups and called `renderToken` (which ran `prev`/`next` hidden-token loops) even on simple inline tags (`<strong>`, `<em>`, `<s>`).
   - *Fix:* Replaced `escapeHtml` with a single-pass `charCodeAt` loop with `ch > 0x3E` fast reject (zero allocation when clean); inlined `default_rules.text`, `code_inline`, `softbreak`, and non-block inline tag emission directly in `renderInline`, plus a single-attribute fast path in `renderAttrs`.

5. **SIMD `indexOf` Scans & OOB Deopt Fixes (`state_block.ts`, `table.ts`, `backticks.ts`)**
   - *Signal:* `StateBlock` scanned the entire document character-by-character; `table.ts` `escapedSplit` scanned row strings char-by-char and read `charCodeAt(max)` (OOB deopt); `backticks.ts` `buildLastRuns` and `backtick` also triggered `out of bounds` deopts.
   - *Fix:* Switched `StateBlock` line-end discovery to `src.indexOf('\n', pos)`, `escapedSplit` to `str.indexOf('|', pos)`, precomputed table alignment strings (`text-align:*`), added bounds guards in `backticks.ts`, and skipped newline regex when `!content.includes('\n')`.

6. **Early Exits in Post-Processing & Typographer (`fragments_join.ts`, `text_join.ts`, `balance_pairs.ts`, `emphasis.ts`, `strikethrough.ts`, `replacements.ts`)**
   - *Fix:* Skipped empty delimiter lists in `ruler2` post-processors; added single-token fast exit in `fragments_join`; merged `text_join` into a single scan when no adjacent text tokens exist; guarded each `.replace()` in `replace_rare` with cheap `includes()` checks.

## Reproducing Locally

```bash
# 1. Clone upstream markdown-it at the exact baseline commit
git clone https://github.com/markdown-it/markdown-it.git /tmp/mdit-repro
cd /tmp/mdit-repro
git checkout afc279eb12917c9dc336cd366ab369d4ee955913
npm install --no-audit --no-fund && npm run build
mkdir -p /tmp/mdit-baseline && cp -R dist /tmp/mdit-baseline/
ln -s /tmp/mdit-repro/node_modules /tmp/mdit-baseline/node_modules

# 2. Apply the optimization patch & run full upstream verification gate
git apply /path/to/js-v8-turbo-skill/case-studies/markdown-it-perf/markdown-it-v8-perf.patch
npm test

# 3. Run clean ABBA benchmark
node /path/to/js-v8-turbo-skill/case-studies/markdown-it-perf/bench-mdit.mjs \
  --baseline=/tmp/mdit-baseline/dist/markdown-it.mjs \
  --candidate=/tmp/mdit-repro/dist/markdown-it.mjs \
  --rounds=10 --warmup=4
```
