# Proven V8 JIT Patterns & Anti-Patterns

Concrete V8 Maglev / TurboFan findings verified in Chromium V8 on real-time JavaScript/TypeScript renderers and WebGL/WASM host bridges (originally battle-tested on Three.js r187 scenes in `@deepkolos/three.wasm`).

---

## 1. Contagious `PACKED_DOUBLE_ELEMENTS -> PACKED_ELEMENTS` Transition on Numeric JS Arrays

**Symptom:**
- Pure JS math (e.g. `Matrix4.multiplyMatrices`, `Object3D.updateMatrixWorld`, vector/matrix transforms) runs **~2× slower** after the first 1–2 frames or requests, even though the caller never mutates prototype methods.
- `%HasObjectElements(arr)` flips from `false` (`DBL_P`) to `true` (`OBJ_P`) across hundreds of numeric arrays in memory.

**Mechanism in Chromium V8:**
- A shared variable-index read loop (`for (let i = 0; i < len; i++) dst[i] = src[i]`) whose `KeyedLoadIC` observes a mix of `Float32Array`, boxed JS arrays (`OBJ_P`), and unboxed double arrays (`DBL_P`, such as `Matrix4.elements`) can trigger an **in-place elements-kind transition** of `DBL_P -> OBJ_P` on read.
- Once even one numeric array becomes `OBJ_P`, subsequent `copy()` / `compose()` / `multiply()` calls record `OBJ_P` in their `KeyedStoreIC` and cascade-convert every other numeric array they touch.

**Fix:**
- Never mix `TypedArray` (`Float32Array`, `Int32Array`, ...) and plain JS `number[]` in the same variable-index loop.
- Split into separate monomorphic helpers:
  - `typedArrayChanged(entry, src: Float32Array, len)`
  - `mat4JsArrayChanged(entry, src: number[])` — fully unrolled constant-index `src[0] .. src[15]`
  - `mat3JsArrayChanged(entry, src: number[])` — fully unrolled constant-index `src[0] .. src[8]`
- Observed real-world impact (Three.js scene with 964 matrices): `964 / 964` matrices stay `DBL_P`, `multiplyMatrices` (1M) drops **`23.0 → 10.5 ms`**, `updateMatrixWorld` (300×) drops **`20.8 → 10.5 ms`**, logic-phase overhead drops from **`+20%` → `0%`**.

---

## 2. Per-Call Inline Callback Object Deopts (`Insufficient type feedback`)

**Symptom:**
- `--trace-deopt-verbose` logs repeated `MAGLEV deopt-eager: Insufficient type feedback for generic named access` inside a tiny inlined arrow callback.

**Mechanism:**
- Creating a fresh `{ onTexture: () => ..., addStats: () => ... }` object literal on every frame/request allocates fresh closure instances with fresh feedback cells each call, breaking Maglev/TurboFan speculative inlining across invocations.

**Fix:**
- Allocate the host callback object and its return scratch records **once in the constructor** and pass the persistent instance on every hot call.

---

## 3. Dynamic Property Keys (`obj[key]`) & Conditional Object Spreads (`{ ... }`)

**Symptom:**
- High self-time and `wrong map` / `Insufficient type feedback for object literal` deopts inside hot loops, dispatchers, or batch executors.

**Mechanism:**
- `obj[cacheProp]` where `cacheProp` alternates among multiple strings degrades to a megamorphic `KeyedLoadIC`.
- Conditional spreads `{ obj, mat, ...(gStart !== undefined ? { groupStart: gStart } : {}) }` produce multiple distinct V8 hidden classes (Maps) inside the same array, turning downstream property reads polymorphic or megamorphic.
- Nested helper closures defined inside a 1,000+ element loop allocate 1,000+ closure objects per frame.

**Fix:**
- **Static-property slot helpers**: dispatch via a small integer enum (`slotKind: 0 | 1 | 2`) to direct named property reads (`o.__slotA`, `o.__slotB`, `o.__slotC`).
- **Fixed-shape records**: always initialize all fields in the exact same order using sentinel values (`-1`, `0`, or `null`), stored in reusable pools (use depth-indexed pools `pools[depth]` if the path can be re-entrant, e.g. Reflector / Water / CubeCamera).
- **Zero-GC scratch objects**: reuse fixed-shape scratch objects and cache typed-array views (e.g. `Uint32Array`) per underlying `ArrayBuffer` (`WeakMap` or cached field).
- **Inline the common fast path** directly inside hot loops so no per-item closure is allocated.
- **Unroll small fixed-length copy/diff loops** (e.g. 9-float / 16-float matrices).
- **O(1) structure validation**: guard expensive O(N) traversals or hook scans with an integer `epoch` / version counter and precomputed boolean flags (`hasHooks`).

---

## 4. Useful V8 Natives Intrinsics Cheatsheet

Only use inside diagnostic scripts launched with `--allow-natives-syntax` (Node.js: `node --allow-natives-syntax ...`; Chromium: `--js-flags=--allow-natives-syntax`):

```js
%HasFastProperties(obj)        // false => dictionary mode (SlowProperties)
%HaveSameMap(a, b)             // true => identical V8 hidden class (Map)
%HasSmiElements(arr)           // PACKED_SMI_ELEMENTS
%HasDoubleElements(arr)        // PACKED_DOUBLE_ELEMENTS (ideal for numeric arrays)
%HasObjectElements(arr)        // PACKED_ELEMENTS (boxed — avoid for hot numeric arrays!)
%HasHoleyElements(arr)         // HOLEY_* (avoid holes in hot arrays)
%GetOptimizationStatus(fn)     // bitmask: 1<<4 optimized, 1<<5 TurboFan, 1<<13 Maglev
```

Important: In Playwright scripts, call intrinsics via `eval('%HasDoubleElements(a)')` inside `page.evaluate(...)` so the outer Node.js process does not fail to parse `%` natives syntax when only Chromium has `--allow-natives-syntax` enabled.
