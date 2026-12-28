# Proven V8 JIT Patterns & Anti-Patterns

Concrete V8 Sparkplug / Maglev / TurboFan findings grounded in [v8.dev/blog](https://v8.dev/blog) internals and verified on real-time renderers (`@deepkolos/three.wasm`) and pure-JS parsers/serializers (`eemeli/yaml`, `fast-xml-parser`, `markdown-it`).

---

## 1. Contagious `PACKED_DOUBLE_ELEMENTS -> PACKED_ELEMENTS` Transition on Numeric JS Arrays

**References:** [Elements kinds in V8](https://v8.dev/blog/elements-kinds)

**Symptom:**
- Pure JS math (e.g. `Matrix4.multiplyMatrices`, `Object3D.updateMatrixWorld`, vector/matrix transforms) runs **~2× slower** after the first 1–2 frames or requests, even though the caller never mutates prototype methods.
- `%HasObjectElements(arr)` flips from `false` (`DBL_P`) to `true` (`OBJ_P`) across hundreds of numeric arrays in memory.

**Mechanism in Chromium V8:**
- A shared variable-index read loop (`for (let i = 0; i < len; i++) dst[i] = src[i]`) whose `KeyedLoadIC` observes a mix of `Float32Array`, boxed JS arrays (`OBJ_P`), and unboxed double arrays (`DBL_P`, such as `Matrix4.elements`) can trigger an **in-place elements-kind transition** of `DBL_P -> OBJ_P` on read.
- Once even one numeric array becomes `OBJ_P`, subsequent `copy()` / `compose()` / `multiply()` calls record `OBJ_P` in their `KeyedStoreIC` and cascade-convert every other numeric array they touch.
- Similarly, `new Array(N)` allocates `HOLEY_SMI_ELEMENTS` (holes force prototype-chain checks on out-of-bounds/empty slots), and writing a non-number sentinel transitions it irreversibly to `HOLEY_ELEMENTS`.

**Fix:**
- Never mix `TypedArray` (`Float32Array`, `Int32Array`, ...) and plain JS `number[]` in the same variable-index loop.
- Split into separate monomorphic helpers:
  - `typedArrayChanged(entry, src: Float32Array, len)`
  - `mat4JsArrayChanged(entry, src: number[])` — fully unrolled constant-index `src[0] .. src[15]`
  - `mat3JsArrayChanged(entry, src: number[])` — fully unrolled constant-index `src[0] .. src[8]`
- Prefer literal `[]` (or `Array.from` / `TypedArray`) over `new Array(N)` + sparse fill, and keep loop bounds strictly `< arr.length` so V8 never records an out-of-bounds (`out of bounds`) deopt.

---

## 2. Field Representation & Shape Deprecation Cliffs (`null` / `Smi -> Double`)

**References:** [The story of a V8 performance cliff in React](https://v8.dev/blog/react-cliff) · [Slack tracking in V8](https://v8.dev/blog/slack-tracking)

**Symptom:**
- `wrong map` or `not a Smi` deopts on a single class whose instances all look identical in source code, or memory bloat/slowdowns when properties are added dynamically after construction.

**Mechanism in V8:**
- V8 tracks per-property internal representations (`Smi`, `Double`, `HeapObject`, `Tagged`) on every Hidden Class (Map).
- Initializing a numeric field to `null` or `undefined` forces `Tagged` (`HeapObject`) representation, disabling unboxed numeric storage; transitioning a field from `Smi` (`0`) to `Double` (`0.5` / `NaN`) on a later instance deprecates the old Map chain and triggers migrations/deopts (especially severe if `Object.preventExtensions`/`seal`/`freeze` was called).
- V8 uses **slack tracking** during the first 7 instances of a constructor to determine how many in-object properties to reserve. Properties added *after* construction or conditionally (`if (x) this.y = y`) spill into out-of-object backing stores or split the Map tree.

**Fix:**
- Initialize **every** field in the constructor in the exact same order, using type-consistent defaults (`0` for Smi ints, `0.0` / `Number.NaN` for float-heavy fields, `''` for strings, `null` only for object references).
- Never initialize numeric fields with `null` and later overwrite with floats (`x = null; ... p.x = 0.1;`).

---

## 3. Transpiled Class Fields (`_defineProperty`) & Per-Instance `Object.defineProperty`

**References:** [Fast properties in V8](https://v8.dev/blog/fast-properties) · [Faster initialization of instances with new class features](https://v8.dev/blog/faster-class-features)

**Symptom:**
- `_defineProperty` or `Object.defineProperty` shows up in CPU Profiler self-time inside hot constructors (e.g. parser state objects or AST nodes instantiated thousands of times per document).

**Mechanism:**
- When TypeScript / Vite / OXC / Babel targets `es2015`–`es2021` with `useDefineForClassFields` semantics, ES class field initializers (`pos = 0`, `tokens = []`) transpile to `_defineProperty(this, 'pos', 0)` helper calls on every `new`.
- Calling `Object.defineProperty(this, 'schema', { enumerable: false, ... })` inside an AST node constructor (e.g. `YAMLMap`, `YAMLSeq`) bypasses fast in-object initialization.

**Fix:**
- In hot classes shipped to older JS targets, declare field types with `declare` and assign them directly in the `constructor` (`this.pos = 0`).
- For non-enumerable internal references (like `schema` on AST collections), use an ES private field (`#schema`) paired with a prototype getter/setter — preserves `Object.keys` / `toEqual` non-enumerability with zero per-instance `Object.defineProperty` calls (note: avoid calling `super()` inside a nested arrow closure in subclasses with private methods, which falls back to `%AddPrivateBrand`).
- Watch for double allocation when a class field initializer (`values = new Map()`) is immediately overwritten in the constructor (`this.values = new Map(...)`).

---

## 4. Dictionary Mode (`delete`), Dynamic Property Keys & Conditional Spreads

**References:** [Fast properties in V8](https://v8.dev/blog/fast-properties) · [Fast `for-in` in V8](https://v8.dev/blog/fast-for-in)

**Symptom:**
- `%HasFastProperties(obj)` returns `false` (`SlowProperties` / dictionary mode); `wrong map` or `Insufficient type feedback for object literal` deopts inside hot loops, dispatchers, or CST/AST builders.

**Mechanism:**
- `delete obj.prop` (especially on non-last properties) transitions `obj` to a hash-table dictionary backing store, permanently disabling inline-cached fixed-offset loads and breaking V8's fast `for-in` enum cache.
- `obj[cacheProp]` where `cacheProp` alternates among multiple strings degrades to a megamorphic `KeyedLoadIC`.
- Conditional spreads `{ obj, mat, ...(gStart !== undefined ? { groupStart: gStart } : {}) }` generate up to $2^k$ distinct V8 Maps inside the same array (exceeding V8's 4-Map polymorphic IC ceiling → Megamorphic).
- Assigning `obj[1] = ...; obj.startIndex = ...` mixes integer elements and named properties on the same record.

**Fix:**
- **Never `delete` hot properties**: use sentinel values (`-1`, `undefined`, or `null`) or construct a clean replacement object with a fixed shape (e.g. `fixFlowSeqItems` in `eemeli/yaml`: 160 dictionary-mode objects → `0`).
- **Static-property slot helpers**: dispatch via a small integer enum (`slotKind: 0 | 1 | 2`) to direct named reads (`o.__slotA`, `o.__slotB`, `o.__slotC`).
- **Fixed-shape pooled records**: always initialize all fields identically in reusable pools (depth-indexed `pools[depth]` if re-entrant).
- **Avoid `Object.keys(obj).length` in inner loops**: when checking emptiness or counting up to 1–2 keys, use a zero-allocation `for..in` with `Object.prototype.hasOwnProperty.call` (which hits V8's Map enum cache without allocating an array).

---

## 5. Per-Call Closure & Context-Slot Type Stability

**References:** [Maglev - V8's Fastest Optimizing JIT](https://v8.dev/blog/maglev) · [Turbocharging V8 with mutable heap numbers](https://v8.dev/blog/mutable-heap-number)

**Symptom:**
- Repeated `MAGLEV` / `TURBOFAN deopt-eager: Insufficient type feedback for generic named access` inside a tiny inlined arrow callback, or unexpected HeapNumber allocation in closure-captured counters/seeds.

**Mechanism:**
- Creating a fresh `{ onTexture: () => ..., addStats: () => ... }` object literal or `.filter(t => ...).find(t => ...)` callback chain on every frame/node allocates fresh closures with fresh feedback cells, defeating Maglev/TurboFan inlining and creating young-generation GC pressure.
- For closure/module-level variables (`let seed = 0`), V8 tracks a context-slot type state machine (`Smi -> Int32 -> Double -> Other`). Writing a non-integer (`undefined`, `null`, float, string) to an integer slot permanently degrades it to `Other` (a sink state) and forces deopts + HeapNumber boxing.

**Fix:**
- Allocate persistent host callback objects and scratch records **once in the constructor** (or save/restore mutable fields on a shared `ctx` via `try/finally` instead of `{ ...ctx }` spreading on every recursive call).
- Inline common single-item fast paths directly in loops rather than allocating nested helper closures per element.
- Keep module/closure numeric accumulators & PRNG seeds strictly typed (`let seed = 0` initialized as Smi/Int32, updated via `Math.imul` and `| 0` / `>>> 0`).

---

## 6. Staying on V8's Built-In Fast Paths (`JSON.stringify`, `indexOf`, `async/await`, Compile Hints)

**References:** [How we made `JSON.stringify` more than twice as fast](https://v8.dev/blog/json-stringify) · [Faster async functions and promises](https://v8.dev/blog/fast-async) · [Explicit Compile Hints](https://v8.dev/blog/explicit-compile-hints)

- **`JSON.stringify` 2× side-effect-free fast path (V8 13.x+):**
  - Stays on V8's iterative SIMD fast path *only* when: (1) no `replacer` or `space` argument is passed, (2) objects/arrays are plain data with standard prototypes and no `.toJSON()` method, and (3) objects do **not** have array-like indexed keys (`'0'`, `'1'`, ...).
  - Avoid building huge `ConsString` trees right before `JSON.stringify` if serializing repeatedly; prefer plain ASCII/one-byte strings when possible (a single non-ASCII char promotes the entire string to two-byte representation).
- **Bulk native `indexOf` & charCode lookup tables vs char-by-char / RegExp loops:**
  - Replace `str += src[i]` char-by-char concatenation with `src.indexOf('<', i)` + `src.substring(start, end)` (uses V8's SIMD string search).
  - Guard sticky/global RegExps (`indicator.exec`, `docMarker.exec`, `replace`, `escapeHtml`) with O(1) first-char `charCodeAt` checks or a 128-byte `Uint8Array` ASCII lookup table (eliminates RegExp engine entry on 90%+ of tokens).
  - Replace dynamic `process.env.FLAG` reads inside hot loops with a module-level cached boolean (`process.env` in Node.js is a C++ NamedPropertyInterceptor that cannot be folded by TurboFan).
- **Prefer native `async`/`await` over hand-written Promise chains:** V8 eliminates extra microticks and throwaway promises for native `async`/`await` (unless `async_hooks` forces throwaway promises).
- **Startup latency (`//# allFunctionsCalledOnLoad`):** For large web entry bundles where most top-level functions run during initial page load, V8's Explicit Compile Hints magic comment (`//# allFunctionsCalledOnLoad`) avoids redundant pre-parse + lazy on-demand parse on the main thread (verify with `--js-flags=--log-function_events` in a clean user-data-dir).

---

## 7. Useful V8 Natives Intrinsics & Diagnostic Flags Cheatsheet

Only use inside diagnostic scripts launched with `--allow-natives-syntax` (Node.js: `node --allow-natives-syntax ...`; Chromium: `--js-flags=--allow-natives-syntax`):

```js
%HasFastProperties(obj)        // false => dictionary mode (SlowProperties)
%HaveSameMap(a, b)             // true => identical V8 hidden class (Map)
%HasSmiElements(arr)           // PACKED_SMI_ELEMENTS
%HasDoubleElements(arr)        // PACKED_DOUBLE_ELEMENTS (ideal for numeric arrays)
%HasObjectElements(arr)        // PACKED_ELEMENTS (boxed — avoid for hot numeric arrays!)
%HasHoleyElements(arr)         // HOLEY_* (avoid holes in hot arrays)
%GetOptimizationStatus(fn)     // bitmask: 1<<4 optimized, 1<<5 TurboFan, 1<<13 Maglev
%DebugPrint(obj)               // prints Map address, in-object/out-of-object props, elements kind
```

Additional V8 diagnostic flags (never keep on during final ABBA measurements):

```text
--trace-deopt --trace-deopt-verbose        # exact callee/caller line:col + bailout reason
--trace-ic                                 # inline cache transitions (0->1->P->N megamorphic)
--trace-maps                               # hidden class (Map) creation, transitions & deprecations
--log-function_events                      # lazy vs eager parsing / compilation events (startup)
```

Important: In Playwright scripts, call intrinsics via `eval('%HasDoubleElements(a)')` inside `page.evaluate(...)` so the outer Node.js process does not fail to parse `%` natives syntax when only Chromium has `--allow-natives-syntax` enabled.
