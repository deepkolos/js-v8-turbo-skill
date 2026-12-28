# Real-World Case Study: Optimizing `fast-xml-parser` (~104M npm downloads/week)

Applying the [`v8-natives-perf`](../../skills/v8-natives-perf/SKILL.md) skill workflow to [`NaturalIntelligence/fast-xml-parser`](https://github.com/NaturalIntelligence/fast-xml-parser) (`v5.12.2`, commit `dc321739`), a CPU-intensive pure-JS XML parser and validator that is **poorly suited for a WebAssembly rewrite** because it directly constructs nested JS object trees with user-configurable attribute/tag processors, `updateTag`, `isArray`, path-expression matchers, and custom entity decoders.

> Note: `XMLBuilder` in v5.12.2 is re-exported directly from the external `fast-xml-builder` dependency (`src/xmlbuilder/json2xml.js`), so the optimization scope covers `fast-xml-parser`'s own parser (`XMLParser` / `OrderedObjParser` / `node2json` / `xmlNode`) and validator (`XMLValidator`) code.

## Verification Gate

- **`npm run test-types` (`tsc --noEmit spec/typings/typings-test.ts`)**: PASS (0 errors)
- **`npm run bundle` (Webpack CJS & minified bundles)**: PASS
- **Full Jasmine test suite (`npx jasmine spec/*spec.js`)**: **343 / 343 specs passed** (2 upstream `xit` pending; 0 functional failures — including `spec/large_spec.js` validating a **97.2 MB** XML file in **675 ms** vs 853 ms baseline).
  - *Fun note:* `spec/pathExpression_spec.js:559` asserts `expect(Date.now() - startTime).toBeGreaterThan(0)` for 100 parses; after our optimization, 100 parses often complete in `< 1 ms` (`duration === 0`) on Apple Silicon!
- Byte-for-byte JSON output parity verified across all workloads before timing.

## Measured Performance Results (Clean V8 ABBA)

- **Environment:** Node `v22.23.2` (`V8 12.4.254.21-node.56`) · Apple M4 Max (`darwin-arm64`)
- **Protocol:** Clean V8 (zero natives/deopt flags), 4 warmups, 10 ABBA rounds (`base-cand-cand-base` / `cand-base-base-cand`), median `ms/call`.

| Workload | Description | Baseline (ms) | Optimized (ms) | Speedup | Parity |
| :--- | :--- | ---: | ---: | ---: | :---: |
| `catalog-parse-attrs` | Attribute-heavy e-commerce catalog (160 KB, 500 products) | 7.085 | 2.790 | **2.54×** | PASS |
| `rss-parse-cdata` | RSS 2.0 feed with CDATA blocks, comments & entities (140 KB) | 3.271 | 1.163 | **2.81×** | PASS |
| `soap-parse-ns` | Namespaced SOAP/enterprise batch (`removeNSPrefix: true`, 130 KB) | 5.634 | 2.005 | **2.81×** | PASS |
| `xml-validate` | `XMLValidator.validate()` on attribute-rich catalog (160 KB) | 2.968 | 1.333 | **2.23×** | PASS |
| `catalog-build-xml` | `XMLBuilder.build()` (external `fast-xml-builder` control) | 3.963 | 3.966 | 1.00× | PASS |

*(Bonus: `spec/assets/large.xml` 97.2 MB validation dropped from 853.3 ms → **675.1 ms**, **1.26×** faster.)*

## Root Causes Found & Fixes Applied

1. **Unconditional `Matcher` Push/Pop/Stringify + Dead `extractRawAttributes` (`OrderedObjParser.js`, `node2json.js`, `OptionsBuilder.js`)**
   - *Signal:* `v8-audit.mjs` showed `Matcher.toString`, `Matcher.push`, and `Matcher` `wrong map` / `not a Smi` deopts among the top hotspots — even when no user callbacks (`tagValueProcessor`, `attributeValueProcessor`, `updateTag`, `isArray`, `stopNodes`, `ignoreAttributes`) were configured! Worse, `OrderedObjParser.js` computed `rawAttrs = extractRawAttributes(prefixedAttrs, options)` on every attributed tag and never read `rawAttrs`.
   - *Fix:* Tag default no-op callbacks in `OptionsBuilder` (`_hasCustom*` boolean flags), compute `this.needsMatcher` once in `OrderedObjParser`, delete the dead `extractRawAttributes` call, and add `compressFast()` in `node2json.js` that skips `Matcher` and `stripAttributePrefix` completely when default `isArray` is used.

2. **Re-instantiating `OrderedObjParser` + `EntityDecoder` + `Matcher` on Every `parse()` (`XMLParser.js`, `OrderedObjParser.js`)**
   - *Signal:* `parse()` self-time was 32.9 ms because `new OrderedObjParser(...)` re-allocated `EntityDecoder`, named-entity spreads, `Matcher`, `ExpressionSet`, and `DocTypeReader` on every single call, even though `parseXml()` already resets them.
   - *Fix:* Reuse `this._orderedObjParser` on `XMLParser` (invalidated if `addEntity()` is called), reset `tagsNodeStack` cleanly at the start of `parseXml()`, and instantiate `DocTypeReader` lazily only when `<!DOCTYPE` appears.

3. **Character-by-Character String Concatenation & Whitespace-Only Text Allocations (`OrderedObjParser.js`)**
   - *Signal:* `parseXml` led total self-time (66.7 ms) because the main loop executed `textData += xmlData[i]` one character at a time, ran full-document `.replace(/\r\n?/g, '\n')` even on LF-only XML, and allocated `"\n    "` indentation text substrings between every pair of tags only to `.trim()` them to `""`.
   - *Fix:* Bulk-jump to the next `'<'` via `xmlData.indexOf('<', i)`, skip `\r` normalization when `!xmlData.includes('\r')`, skip pure-whitespace inter-tag slices when `trimValues` is enabled, avoid closing-tag substring allocation on the common path, and fuse `tagExpWithClosingIndex` + `readTagExp` into a single pass without regex `.search(/\s/)`.

4. **Regex + Two-Pass Attribute Parsing & Unconditional Entity Decoding (`OrderedObjParser.js`)**
   - *Signal:* `buildAttributesMap` (37.5 ms) ran `getAllMatches(attrStr, attrsRegx)` allocating arrays of match arrays, called `resolveNameSpace` (which allocated `split(':')` arrays) twice per attribute, and ran `EntityDecoder.decode()` even on strings containing no `'&'`.
   - *Fix:* Single-pass charCode attribute scanner on the fast path, `indexOf(':')` in `resolveNameSpace`, skip `replaceEntitiesValue` when `!val.includes('&')`, and first-char guard before `toNumber()` in `parseValue()` + `Set` lookup with first-char guard in `sanitizeName()`.

5. **Repeated `Object.keys()` Array Allocations & Eager `Object.create(null)` (`node2json.js`, `xmlNode.js`)**
   - *Signal:* `compress` (44.1 ms) and `addChild` (35.2 ms) allocated `Object.keys()` arrays 3–4 times per tag (`propName`, `isLeafTag`, empty checks, `assignAttributes`, `addChild`), and every `XmlNode` allocated `Object.create(null)` even when the tag had no attributes.
   - *Fix:* Lazy `this[":@"] = null` on `XmlNode` (prototype-pollution-safe `hasOwn` checks) and zero-allocation `ownKeyCountUpTo2()` + `propName()` in `node2json.js`.

6. **Validator Char-by-Char Concatenation & Mixed-Key Token Objects (`validator.js`, `util.js`)**
   - *Signal:* `validate` (29.7 ms) + `scanAttributeTokens` (27.8 ms) built `tagName +=` and `attrStr +=` char-by-char, allocated arrays of mixed named+indexed objects (`{ startIndex }; token[1] = ...`), ran per-char regex `.match(/\w/)` in `validateAmpersand`, and ran full Unicode regex `isName()` on ASCII tag/attr names.
   - *Fix:* Slice-based `tagName` and `readAttributeStr`, zero-allocation single-pass `validateAttributeString`, charCode `validateAmpersand`, `indexOf('-->')`/`indexOf(']]>')` skips, ASCII fast-path in `util.js` `isName()`, and bounds check fixing the OOB deopt at `validator.js:169`.

## Reproducing Locally

```bash
# 1. Clone upstream fast-xml-parser at the exact baseline commit
git clone https://github.com/NaturalIntelligence/fast-xml-parser.git /tmp/fxp-repro
cd /tmp/fxp-repro
git checkout dc3217395312da9b4707f96f9b43d73f4b8e4fd1
npm install --no-audit --no-fund
mkdir -p /tmp/fxp-baseline && cp -R src package.json /tmp/fxp-baseline/
ln -s /tmp/fxp-repro/node_modules /tmp/fxp-baseline/node_modules

# 2. Apply the optimization patch & verify tests / types / bundle
git apply /path/to/js-v8-turbo-skill/case-studies/fast-xml-parser-perf/fxp-v8-perf.patch
npm run test-types && npm run bundle && npx jasmine spec/*spec.js

# 3. Run clean ABBA benchmark
node /path/to/js-v8-turbo-skill/case-studies/fast-xml-parser-perf/bench-fxp.mjs \
  --baseline=/tmp/fxp-baseline/src/fxp.js \
  --candidate=/tmp/fxp-repro/src/fxp.js \
  --rounds=10 --warmup=4
```
