/**
 * V8 Historical Blog & Real-World JIT Benchmark Cases
 *
 * Each case defines three strictly equivalent implementations producing identical outputs:
 *   1. naive     — Idiomatic JS that triggers a classic V8 JIT trap (documented on v8.dev/blog)
 *   2. optimized — The same JS logic refactored using `v8-natives-perf` skill rules
 *   3. wasm      — Rust compiled to WebAssembly (`wasm32-unknown-unknown`, `-O3` + `wasm-opt -O3`)
 *
 * Each case also exposes an optional `inspectNatives()` callback used in `--diagnose` mode
 * (under `node --allow-natives-syntax`) to show the exact V8 internal state before vs after.
 */

function approxEqual(a, b, relTol = 1e-9, absTol = 1e-6) {
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  return Math.abs(a - b) <= Math.max(absTol, relTol * Math.max(Math.abs(a), Math.abs(b)));
}

function makeLcg(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

// =============================================================================
// Case 1: Elements Kind Contagion on Matrix4 Arrays
// Reference: https://v8.dev/blog/elements-kinds (+ three.wasm Matrix4.elements)
// =============================================================================
function buildCase1ElementsKindContagion(wasm) {
  const COUNT = 512;
  const ROUNDS = 120;

  function makeMat4Array(rng) {
    const a = new Array(16);
    for (let i = 0; i < 16; i++) a[i] = (rng() - 0.5) * 2.0 + 0.125;
    return a;
  }

  function mat4MulUnrolled(a, b, out) {
    const a11 = a[0],  a12 = a[4],  a13 = a[8],  a14 = a[12];
    const a21 = a[1],  a22 = a[5],  a23 = a[9],  a24 = a[13];
    const a31 = a[2],  a32 = a[6],  a33 = a[10], a34 = a[14];
    const a41 = a[3],  a42 = a[7],  a43 = a[11], a44 = a[15];

    const b11 = b[0],  b12 = b[4],  b13 = b[8],  b14 = b[12];
    const b21 = b[1],  b22 = b[5],  b23 = b[9],  b24 = b[13];
    const b31 = b[2],  b32 = b[6],  b33 = b[10], b34 = b[14];
    const b41 = b[3],  b42 = b[7],  b43 = b[11], b44 = b[15];

    out[0]  = a11 * b11 + a12 * b21 + a13 * b31 + a14 * b41;
    out[4]  = a11 * b12 + a12 * b22 + a13 * b32 + a14 * b42;
    out[8]  = a11 * b13 + a12 * b23 + a13 * b33 + a14 * b43;
    out[12] = a11 * b14 + a12 * b24 + a13 * b34 + a14 * b44;

    out[1]  = a21 * b11 + a22 * b21 + a23 * b31 + a24 * b41;
    out[5]  = a21 * b12 + a22 * b22 + a23 * b32 + a24 * b42;
    out[9]  = a21 * b13 + a22 * b23 + a23 * b33 + a24 * b43;
    out[13] = a21 * b14 + a22 * b24 + a23 * b34 + a24 * b44;

    out[2]  = a31 * b11 + a32 * b21 + a33 * b31 + a34 * b41;
    out[6]  = a31 * b12 + a32 * b22 + a33 * b32 + a34 * b42;
    out[10] = a31 * b13 + a32 * b23 + a33 * b33 + a34 * b43;
    out[14] = a31 * b14 + a32 * b24 + a33 * b34 + a34 * b44;

    out[3]  = a41 * b11 + a42 * b21 + a43 * b31 + a44 * b41;
    out[7]  = a41 * b12 + a42 * b22 + a43 * b32 + a44 * b42;
    out[11] = a41 * b13 + a42 * b23 + a43 * b33 + a44 * b43;
    out[15] = a41 * b14 + a42 * b24 + a43 * b34 + a44 * b44;
  }

  // Shared deterministic seed
  const rng = makeLcg(101);
  const rawA = Array.from({ length: COUNT }, () => makeMat4Array(rng));
  const rawB = Array.from({ length: COUNT }, () => makeMat4Array(rng));

  // --- NAIVE setup: simulates a host bridge that previously read/wrote mixed types
  // (Float32Array + boxed object array + Matrix4.elements) or left holey/object elements.
  const naiveA = rawA.map((m) => {
    const arr = [];
    // Holey + boxed transition (PACKED_ELEMENTS) — common when copying through generic helpers
    // or initializing with `new Array(16)` + conditional `null`/object sentinel before filling.
    arr[0] = null;
    for (let i = 0; i < 16; i++) arr[i] = m[i];
    return arr;
  });
  const naiveB = rawB.map((m) => {
    const arr = [];
    arr[0] = null;
    for (let i = 0; i < 16; i++) arr[i] = m[i];
    return arr;
  });
  const naiveOut = Array.from({ length: COUNT }, () => {
    const arr = [];
    arr[0] = null;
    for (let i = 0; i < 16; i++) arr[i] = 0.0;
    return arr;
  });

  // Generic variable-index loop mixing array-like sources (polymorphic KeyedLoadIC)
  function naiveMulGeneric(a, b, out) {
    for (let col = 0; col < 4; col++) {
      const c = col * 4;
      for (let row = 0; row < 4; row++) {
        out[c + row] =
          a[row] * b[c] +
          a[4 + row] * b[c + 1] +
          a[8 + row] * b[c + 2] +
          a[12 + row] * b[c + 3];
      }
    }
  }

  // --- OPTIMIZED JS setup: clean PACKED_DOUBLE_ELEMENTS (or Float64Array) + monomorphic unrolled math
  const optA = rawA.map((m) => Float64Array.from(m));
  const optB = rawB.map((m) => Float64Array.from(m));
  const optOut = Array.from({ length: COUNT }, () => new Float64Array(16));

  // Also keep a PACKED_DOUBLE JS-array version for natives inspection
  const optDoubleArrSample = rawA[0].slice();

  // --- RUST WASM setup
  const aPtr = wasm.exports.alloc_f64(COUNT * 16);
  const bPtr = wasm.exports.alloc_f64(COUNT * 16);
  const outPtr = wasm.exports.alloc_f64(COUNT * 16);
  const memF64 = () => new Float64Array(wasm.exports.memory.buffer);
  {
    const view = memF64();
    const aOff = aPtr >> 3;
    const bOff = bPtr >> 3;
    for (let i = 0; i < COUNT; i++) {
      view.set(rawA[i], aOff + i * 16);
      view.set(rawB[i], bOff + i * 16);
    }
  }

  return {
    id: 'elements-kind-mat4',
    title: 'Elements Kind Contagion & Matrix4 Batch Multiply',
    source: 'https://v8.dev/blog/elements-kinds (+ three.wasm Matrix4.elements)',
    workUnit: `${COUNT * ROUNDS} mat4 multiplies`,
    verify: approxEqual,
    naive() {
      let checksum = 0.0;
      for (let r = 0; r < ROUNDS; r++) {
        for (let i = 0; i < COUNT; i++) {
          naiveMulGeneric(naiveA[i], naiveB[i], naiveOut[i]);
          checksum += naiveOut[i][0] + naiveOut[i][15];
        }
      }
      return checksum;
    },
    optimized() {
      let checksum = 0.0;
      for (let r = 0; r < ROUNDS; r++) {
        for (let i = 0; i < COUNT; i++) {
          const out = optOut[i];
          mat4MulUnrolled(optA[i], optB[i], out);
          checksum += out[0] + out[15];
        }
      }
      return checksum;
    },
    wasm() {
      return wasm.exports.bench_mat4_batch(aPtr, bPtr, outPtr, COUNT, ROUNDS);
    },
    inspectNatives() {
      return {
        naive_HasObjectElements: eval('%HasObjectElements(naiveA[0])'),
        naive_HasDoubleElements: eval('%HasDoubleElements(naiveA[0])'),
        optJsArr_HasDoubleElements: eval('%HasDoubleElements(optDoubleArrSample)'),
        optTypedArray: optA[0].constructor.name,
      };
    },
  };
}

// =============================================================================
// Case 2: Megamorphic Object Shapes vs Fixed-Shape Monomorphic IC
// Reference: https://v8.dev/blog/fast-properties + https://v8.dev/blog/maglev
// =============================================================================
function buildCase2MegamorphicShapes(wasm) {
  const COUNT = 4096;
  const ROUNDS = 80;
  const DT = 0.016;
  const rng = makeLcg(202);

  const init = Array.from({ length: COUNT }, () => [
    (rng() - 0.5) * 100, // x
    (rng() - 0.5) * 100, // y
    (rng() - 0.5) * 10,  // vx
    (rng() - 0.5) * 10,  // vy
    0.5 + rng() * 4.0,   // mass
    0.95 + rng() * 0.04, // drag
  ]);

  // --- NAIVE: 8 distinct V8 Hidden Classes (Maps) via conditional object spreads & varying key orders
  // Exceeds V8's 4-shape polymorphic IC limit -> Megamorphic generic property lookup!
  function makeNaiveEntities() {
    return init.map((d, i) => {
      const k = i % 8;
      if (k === 0) return { x: d[0], y: d[1], vx: d[2], vy: d[3], mass: d[4], drag: d[5] };
      if (k === 1) return { y: d[1], x: d[0], vx: d[2], vy: d[3], mass: d[4], drag: d[5], tag: i };
      if (k === 2) return { vx: d[2], vy: d[3], x: d[0], y: d[1], drag: d[5], mass: d[4], flag: true };
      if (k === 3) return { mass: d[4], drag: d[5], x: d[0], y: d[1], vx: d[2], vy: d[3], layer: 1 };
      if (k === 4) return { id: i, x: d[0], y: d[1], vx: d[2], vy: d[3], mass: d[4], drag: d[5] };
      if (k === 5) return { extra: 0, y: d[1], vy: d[3], x: d[0], vx: d[2], mass: d[4], drag: d[5] };
      if (k === 6) return { a: 1, b: 2, x: d[0], y: d[1], vx: d[2], vy: d[3], mass: d[4], drag: d[5] };
      return { drag: d[5], mass: d[4], vy: d[3], vx: d[2], y: d[1], x: d[0], kind: 'p' };
    });
  }

  // --- OPTIMIZED: Single monomorphic class (1 Map across all 4,096 entities)
  class Particle {
    constructor(x, y, vx, vy, mass, drag) {
      this.x = x;
      this.y = y;
      this.vx = vx;
      this.vy = vy;
      this.mass = mass;
      this.drag = drag;
    }
  }
  function makeOptEntities() {
    return init.map((d) => new Particle(d[0], d[1], d[2], d[3], d[4], d[5]));
  }

  // --- WASM buffer
  const dataPtr = wasm.exports.alloc_f64(COUNT * 6);
  function resetWasmData() {
    const view = new Float64Array(wasm.exports.memory.buffer, dataPtr, COUNT * 6);
    for (let i = 0; i < COUNT; i++) {
      const d = init[i];
      const o = i * 6;
      view[o] = d[0];
      view[o + 1] = d[1];
      view[o + 2] = d[2];
      view[o + 3] = d[3];
      view[o + 4] = d[4];
      view[o + 5] = d[5];
    }
  }

  const naiveEntities = makeNaiveEntities();
  const optEntities = makeOptEntities();

  function resetEntities(arr) {
    for (let i = 0; i < COUNT; i++) {
      const e = arr[i];
      const d = init[i];
      e.x = d[0]; e.y = d[1]; e.vx = d[2]; e.vy = d[3]; e.mass = d[4]; e.drag = d[5];
    }
  }

  function stepMegamorphic(list) {
    let sum = 0.0;
    for (let r = 0; r < ROUNDS; r++) {
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        const invM = 1.0 / e.mass;
        const vx = e.vx * e.drag + 0.01 * invM;
        const vy = e.vy * e.drag - 0.098 * DT;
        const x = e.x + vx * DT;
        const y = e.y + vy * DT;
        e.x = x;
        e.y = y;
        e.vx = vx;
        e.vy = vy;
        sum += x * 0.5 + y * 0.25;
      }
    }
    return sum;
  }

  function stepMonomorphic(list) {
    let sum = 0.0;
    for (let r = 0; r < ROUNDS; r++) {
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        const invM = 1.0 / e.mass;
        const vx = e.vx * e.drag + 0.01 * invM;
        const vy = e.vy * e.drag - 0.098 * DT;
        const x = e.x + vx * DT;
        const y = e.y + vy * DT;
        e.x = x;
        e.y = y;
        e.vx = vx;
        e.vy = vy;
        sum += x * 0.5 + y * 0.25;
      }
    }
    return sum;
  }

  return {
    id: 'megamorphic-shape-ic',
    title: 'Megamorphic Object Shapes (8 Maps) vs Monomorphic Class',
    source: 'https://v8.dev/blog/fast-properties + https://v8.dev/blog/maglev',
    workUnit: `${COUNT * ROUNDS} particle integrations`,
    verify: approxEqual,
    reset(variant) {
      if (variant === 'naive') resetEntities(naiveEntities);
      else if (variant === 'optimized') resetEntities(optEntities);
      else if (variant === 'wasm') resetWasmData();
    },
    naive() {
      return stepMegamorphic(naiveEntities);
    },
    optimized() {
      return stepMonomorphic(optEntities);
    },
    wasm() {
      return wasm.exports.bench_shape_ic(dataPtr, COUNT, ROUNDS, DT);
    },
    inspectNatives() {
      let naiveSame01 = eval('%HaveSameMap(naiveEntities[0], naiveEntities[1])');
      let optSame01 = eval('%HaveSameMap(optEntities[0], optEntities[1])');
      return {
        naive_SameMap_0_1: naiveSame01,
        opt_SameMap_0_1: optSame01,
        opt_FastProperties: eval('%HasFastProperties(optEntities[0])'),
      };
    },
  };
}

// =============================================================================
// Case 3: Holey & Boxed Array vs Packed Double Array Sliding Reduction
// Reference: https://v8.dev/blog/elements-kinds ("Avoid creating holes", "Avoid out-of-bounds reads")
// =============================================================================
function buildCase3HoleyArray(wasm) {
  const LEN = 16384;
  const ROUNDS = 80;
  const rng = makeLcg(303);

  const src = new Float64Array(LEN);
  for (let i = 0; i < LEN; i++) src[i] = (rng() - 0.5) * 100.0;

  // --- NAIVE: `new Array(LEN)` creates HOLEY_SMI_ELEMENTS; writing a non-number sentinel
  // transitions it irreversibly to HOLEY_ELEMENTS (boxed pointers + hole checks).
  const naiveArr = new Array(LEN);
  naiveArr[0] = 'sentinel';
  for (let i = 0; i < LEN; i++) naiveArr[i] = src[i];

  // --- OPTIMIZED: PACKED_DOUBLE_ELEMENTS (or Float64Array) with tight bounds `LEN - 3`
  const optArr = Array.from(src);

  // --- WASM
  const arrPtr = wasm.exports.alloc_f64(LEN);
  new Float64Array(wasm.exports.memory.buffer, arrPtr, LEN).set(src);

  return {
    id: 'holey-vs-packed-array',
    title: 'Holey Boxed Array vs Packed Double Array Reduction',
    source: 'https://v8.dev/blog/elements-kinds',
    workUnit: `${(LEN - 3) * ROUNDS} sliding-window steps`,
    verify: approxEqual,
    naive() {
      let total = 0.0;
      const limit = LEN - 3;
      for (let r = 0; r < ROUNDS; r++) {
        let acc = 0.0;
        for (let i = 0; i < limit; i++) {
          acc +=
            (naiveArr[i] ?? 0) * 0.5 +
            (naiveArr[i + 1] ?? 0) * 0.25 +
            (naiveArr[i + 2] ?? 0) * 0.15 +
            (naiveArr[i + 3] ?? 0) * 0.10;
        }
        total += acc;
      }
      return total;
    },
    optimized() {
      let total = 0.0;
      const limit = LEN - 3;
      for (let r = 0; r < ROUNDS; r++) {
        let acc = 0.0;
        for (let i = 0; i < limit; i++) {
          acc +=
            optArr[i] * 0.5 +
            optArr[i + 1] * 0.25 +
            optArr[i + 2] * 0.15 +
            optArr[i + 3] * 0.10;
        }
        total += acc;
      }
      return total;
    },
    wasm() {
      return wasm.exports.bench_array_reduce(arrPtr, LEN, ROUNDS);
    },
    inspectNatives() {
      return {
        naive_Holey: eval('%HasHoleyElements(naiveArr)'),
        naive_ObjectElements: eval('%HasObjectElements(naiveArr)'),
        opt_Holey: eval('%HasHoleyElements(optArr)'),
        opt_DoubleElements: eval('%HasDoubleElements(optArr)'),
      };
    },
  };
}

// =============================================================================
// Case 4: Dictionary Mode (`delete` + Dynamic Key + Conditional Spread) vs
//         Monomorphic Draw-Item Pool with Sentinel Values
// Reference: https://v8.dev/blog/fast-properties (+ three.wasm MonomorphicDrawItem)
// =============================================================================
function buildCase4DictionaryAndSpreads(wasm) {
  const COUNT = 2048;
  const ROUNDS = 120;
  const rng = makeLcg(404);

  const raw = Array.from({ length: COUNT }, (_, i) => {
    const meshId = (i * 17 + Math.floor(rng() * 1000)) | 0;
    const matId = (Math.floor(rng() * 64)) | 0;
    const sideOverride = (i % 5 === 0) ? (i % 3) : -1;
    const groupStart = (i % 4 === 0) ? ((i * 3) & 1023) : -1;
    const groupCount = (i % 4 === 0) ? (12 + (i % 48)) : -1;
    const sortKey = (Math.floor(rng() * 65536)) | 0;
    return [meshId, matId, sideOverride, groupStart, groupCount, sortKey];
  });

  // --- NAIVE: Dictionary-mode objects (caused by `delete`) + conditional spreads + dynamic key lookup
  const naiveRecords = raw.map((r, i) => {
    const rec = {
      meshId: r[0],
      matId: r[1],
      ...(r[2] >= 0 ? { sideOverride: r[2] } : {}),
      ...(r[3] >= 0 ? { groupStart: r[3], groupCount: r[4] } : {}),
      sortKey: r[5],
      tmpFlag: i,
    };
    // Deleting a non-last property transitions the object to Slow/Dictionary mode!
    delete rec.tmpFlag;
    delete rec.matId;
    rec.matId = r[1];
    return rec;
  });

  // --- OPTIMIZED: Fixed-shape MonomorphicDrawItem with `-1` sentinels (Fast In-Object Properties)
  class DrawItem {
    constructor(meshId, matId, sideOverride, groupStart, groupCount, sortKey) {
      this.meshId = meshId;
      this.matId = matId;
      this.sideOverride = sideOverride;
      this.groupStart = groupStart;
      this.groupCount = groupCount;
      this.sortKey = sortKey;
    }
  }
  const optRecords = raw.map((r) => new DrawItem(r[0], r[1], r[2], r[3], r[4], r[5]));

  // --- WASM
  const recPtr = wasm.exports.alloc_i32(COUNT * 6);
  {
    const view = new Int32Array(wasm.exports.memory.buffer, recPtr, COUNT * 6);
    for (let i = 0; i < COUNT; i++) {
      const r = raw[i];
      const o = i * 6;
      view[o] = r[0]; view[o + 1] = r[1]; view[o + 2] = r[2];
      view[o + 3] = r[3]; view[o + 4] = r[4]; view[o + 5] = r[5];
    }
  }

  return {
    id: 'dict-mode-draw-dispatch',
    title: 'Dictionary Mode (`delete` + Spreads) vs Fixed-Shape Pool',
    source: 'https://v8.dev/blog/fast-properties (+ three.wasm MonomorphicDrawItem)',
    workUnit: `${COUNT * ROUNDS} draw dispatches`,
    verify: approxEqual,
    naive() {
      const keys = ['meshId', 'matId', 'sideOverride', 'groupStart', 'groupCount', 'sortKey'];
      let score = 0.0;
      for (let r = 0; r < ROUNDS; r++) {
        let acc = 0;
        for (let i = 0; i < naiveRecords.length; i++) {
          const item = naiveRecords[i];
          const meshId = item[keys[0]];
          const matId = item[keys[1]];
          const side = item[keys[2]] !== undefined ? item[keys[2]] : 1;
          const gStart = item[keys[3]] !== undefined ? item[keys[3]] : 0;
          const gCount = item[keys[4]] !== undefined ? item[keys[4]] : 36;
          const sortKey = item[keys[5]];
          acc += (meshId ^ (matId * 31)) + side * 7 + gCount * 3 + gStart + (sortKey & 255);
        }
        score += acc * 1e-6;
      }
      return score;
    },
    optimized() {
      let score = 0.0;
      for (let r = 0; r < ROUNDS; r++) {
        let acc = 0;
        for (let i = 0; i < optRecords.length; i++) {
          const item = optRecords[i];
          const side = item.sideOverride >= 0 ? item.sideOverride : 1;
          const gStart = item.groupStart >= 0 ? item.groupStart : 0;
          const gCount = item.groupCount >= 0 ? item.groupCount : 36;
          acc += (item.meshId ^ (item.matId * 31)) + side * 7 + gCount * 3 + gStart + (item.sortKey & 255);
        }
        score += acc * 1e-6;
      }
      return score;
    },
    wasm() {
      return wasm.exports.bench_draw_dispatch(recPtr, COUNT, ROUNDS);
    },
    inspectNatives() {
      return {
        naive_FastProperties: eval('%HasFastProperties(naiveRecords[0])'),
        opt_FastProperties: eval('%HasFastProperties(optRecords[0])'),
        opt_SameMap_0_1: eval('%HaveSameMap(optRecords[0], optRecords[1])'),
      };
    },
  };
}

// =============================================================================
// Case 5: Integer / Smi Overflow & Per-Iteration Closure Allocation vs
//         `Math.imul` Int32 Monomorphic Loop
// Reference: https://v8.dev/blog/elements-kinds + V8 TurboFan Int32/Smi specialization
// =============================================================================
function buildCase5Int32Hash(wasm) {
  const LEN = 16384;
  const ROUNDS = 100;
  const rng = makeLcg(505);

  const src = new Int32Array(LEN);
  for (let i = 0; i < LEN; i++) src[i] = (Math.floor(rng() * 0x7fffffff) - 0x3fffffff) | 0;

  const naiveArr = Array.from(src);

  // --- WASM
  const arrPtr = wasm.exports.alloc_i32(LEN);
  new Int32Array(wasm.exports.memory.buffer, arrPtr, LEN).set(src);

  return {
    id: 'int32-smi-hash',
    title: 'HeapNumber Overflow + Closure Churn vs `Math.imul` Int32 Loop',
    source: 'https://v8.dev/blog/maglev + V8 TurboFan Int32/Smi specialization',
    workUnit: `${LEN * ROUNDS} hash rounds`,
    verify: (a, b) => a === b,
    naive() {
      let h = 0x12345678 | 0;
      for (let r = 0; r < ROUNDS; r++) {
        // Allocates a fresh step closure + generic `forEach` callback + JS float64 multiply overflow
        const mix = (v) => {
          // Exact 32-bit multiply via split without Math.imul (classic pre-imul / naive big-int bug workaround)
          const hi = ((h >>> 16) * 1664525) & 0xffff;
          const lo = (h & 0xffff) * 1664525;
          h = (((hi << 16) + lo) + (v ^ 1013904223)) | 0;
          h = (h ^ (h >>> 13)) | 0;
        };
        naiveArr.forEach(mix);
      }
      return h;
    },
    optimized() {
      let h = 0x12345678 | 0;
      for (let r = 0; r < ROUNDS; r++) {
        for (let i = 0; i < src.length; i++) {
          h = (Math.imul(h, 1664525) + (src[i] ^ 1013904223)) | 0;
          h = (h ^ (h >>> 13)) | 0;
        }
      }
      return h;
    },
    wasm() {
      return wasm.exports.bench_smi_hash(arrPtr, LEN, ROUNDS);
    },
    inspectNatives() {
      return {
        naive_SmiElements: eval('%HasSmiElements(naiveArr)'),
        opt_TypedArray: src.constructor.name,
      };
    },
  };
}

export function createBenchCases(wasm) {
  return [
    buildCase1ElementsKindContagion(wasm),
    buildCase2MegamorphicShapes(wasm),
    buildCase3HoleyArray(wasm),
    buildCase4DictionaryAndSpreads(wasm),
    buildCase5Int32Hash(wasm),
  ];
}
