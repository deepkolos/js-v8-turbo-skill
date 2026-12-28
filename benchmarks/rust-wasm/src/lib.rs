use core::slice;

// Static bump-like scratch allocator for zero-overhead benchmark buffers.
// All benchmark buffers are allocated once during setup and reused across iterations.
static mut HEAP_PTR: usize = 65536;

#[no_mangle]
pub extern "C" fn alloc_f64(len: usize) -> *mut f64 {
    let bytes = len * core::mem::size_of::<f64>();
    unsafe {
        let aligned = (HEAP_PTR + 7) & !7;
        let end = aligned + bytes;
        let cur_bytes = core::arch::wasm32::memory_size(0) * 65536;
        if end > cur_bytes {
            let needed_pages = (end - cur_bytes + 65535) / 65536;
            core::arch::wasm32::memory_grow(0, needed_pages);
        }
        HEAP_PTR = end;
        aligned as *mut f64
    }
}

#[no_mangle]
pub extern "C" fn alloc_i32(len: usize) -> *mut i32 {
    let bytes = len * core::mem::size_of::<i32>();
    unsafe {
        let aligned = (HEAP_PTR + 3) & !3;
        let end = aligned + bytes;
        let cur_bytes = core::arch::wasm32::memory_size(0) * 65536;
        if end > cur_bytes {
            let needed_pages = (end - cur_bytes + 65535) / 65536;
            core::arch::wasm32::memory_grow(0, needed_pages);
        }
        HEAP_PTR = end;
        aligned as *mut i32
    }
}

// ---------------------------------------------------------------------------
// Case 1: Elements Kind Contagion / Matrix4 Batch Multiply
// (Inspired by v8.dev/blog/elements-kinds + three.wasm Matrix4.elements)
// ---------------------------------------------------------------------------
#[inline(always)]
fn mat4_mul_into(a: &[f64], b: &[f64], out: &mut [f64]) {
    let a11 = a[0]; let a12 = a[4]; let a13 = a[8];  let a14 = a[12];
    let a21 = a[1]; let a22 = a[5]; let a23 = a[9];  let a24 = a[13];
    let a31 = a[2]; let a32 = a[6]; let a33 = a[10]; let a34 = a[14];
    let a41 = a[3]; let a42 = a[7]; let a43 = a[11]; let a44 = a[15];

    let b11 = b[0]; let b12 = b[4]; let b13 = b[8];  let b14 = b[12];
    let b21 = b[1]; let b22 = b[5]; let b23 = b[9];  let b24 = b[13];
    let b31 = b[2]; let b32 = b[6]; let b33 = b[10]; let b34 = b[14];
    let b41 = b[3]; let b42 = b[7]; let b43 = b[11]; let b44 = b[15];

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

#[no_mangle]
pub extern "C" fn bench_mat4_batch(
    a_ptr: *const f64,
    b_ptr: *const f64,
    out_ptr: *mut f64,
    count: usize,
    rounds: usize,
) -> f64 {
    let a = unsafe { slice::from_raw_parts(a_ptr, count * 16) };
    let b = unsafe { slice::from_raw_parts(b_ptr, count * 16) };
    let out = unsafe { slice::from_raw_parts_mut(out_ptr, count * 16) };

    let mut checksum = 0.0f64;
    for _ in 0..rounds {
        for i in 0..count {
            let off = i * 16;
            mat4_mul_into(&a[off..off + 16], &b[off..off + 16], &mut out[off..off + 16]);
            checksum += out[off] + out[off + 15];
        }
    }
    checksum
}

// ---------------------------------------------------------------------------
// Case 2: Polymorphic/Megamorphic Shape IC vs Fixed-Shape Structs
// (Inspired by v8.dev/blog/fast-properties + v8.dev/blog/maglev)
// Each entity has 6 f64 fields: [x, y, vx, vy, mass, drag]
// ---------------------------------------------------------------------------
#[no_mangle]
pub extern "C" fn bench_shape_ic(
    data_ptr: *mut f64,
    count: usize,
    rounds: usize,
    dt: f64,
) -> f64 {
    let data = unsafe { slice::from_raw_parts_mut(data_ptr, count * 6) };
    let mut sum = 0.0f64;
    for _ in 0..rounds {
        for i in 0..count {
            let o = i * 6;
            let drag = data[o + 5];
            let mass = data[o + 4];
            let inv_m = 1.0 / mass;
            let vx = data[o + 2] * drag + 0.01 * inv_m;
            let vy = data[o + 3] * drag - 0.098 * dt;
            let x = data[o] + vx * dt;
            let y = data[o + 1] + vy * dt;
            data[o] = x;
            data[o + 1] = y;
            data[o + 2] = vx;
            data[o + 3] = vy;
            sum += x * 0.5 + y * 0.25;
        }
    }
    sum
}

// ---------------------------------------------------------------------------
// Case 3: Holey / Out-of-Bounds / Mixed-Kind Array Reduction
// (Inspired by v8.dev/blog/elements-kinds)
// Computes weighted sliding sum over an f64 buffer.
// ---------------------------------------------------------------------------
#[no_mangle]
pub extern "C" fn bench_array_reduce(
    arr_ptr: *const f64,
    len: usize,
    rounds: usize,
) -> f64 {
    let arr = unsafe { slice::from_raw_parts(arr_ptr, len) };
    let mut total = 0.0f64;
    let limit = if len > 3 { len - 3 } else { 0 };
    for _ in 0..rounds {
        let mut acc = 0.0f64;
        for i in 0..limit {
            acc += arr[i] * 0.5 + arr[i + 1] * 0.25 + arr[i + 2] * 0.15 + arr[i + 3] * 0.10;
        }
        total += acc;
    }
    total
}

// ---------------------------------------------------------------------------
// Case 4: Dictionary Mode (delete / dynamic keys) vs Fast In-Object Properties
// (Inspired by v8.dev/blog/fast-properties)
// Packed draw records: [meshId, matId, sideOverride, groupStart, groupCount, sortKey] (6 i32s)
// ---------------------------------------------------------------------------
#[no_mangle]
pub extern "C" fn bench_draw_dispatch(
    records_ptr: *const i32,
    count: usize,
    rounds: usize,
) -> f64 {
    let rec = unsafe { slice::from_raw_parts(records_ptr, count * 6) };
    let mut score = 0.0f64;
    for _ in 0..rounds {
        let mut acc: i64 = 0;
        for i in 0..count {
            let o = i * 6;
            let mesh_id = rec[o] as i64;
            let mat_id = rec[o + 1] as i64;
            let side = rec[o + 2] as i64;
            let g_start = rec[o + 3] as i64;
            let g_count = rec[o + 4] as i64;
            let sort_key = rec[o + 5] as i64;

            let eff_side = if side >= 0 { side } else { 1 };
            let eff_count = if g_count >= 0 { g_count } else { 36 };
            let eff_start = if g_start >= 0 { g_start } else { 0 };
            acc += (mesh_id ^ (mat_id * 31)) + eff_side * 7 + eff_count * 3 + eff_start + (sort_key & 255);
        }
        score += (acc as f64) * 1e-6;
    }
    score
}

// ---------------------------------------------------------------------------
// Case 5: Integer / Smi Overflow & Deopt Loop (Smi vs HeapNumber)
// (Inspired by v8.dev/blog/fast-for-in & v8.dev/blog/elements-kinds & TurboFan Smi spec)
// Evaluates polynomial hash + accumulation over i32 array with exact JS-compatible arithmetic.
// ---------------------------------------------------------------------------
#[no_mangle]
pub extern "C" fn bench_smi_hash(
    arr_ptr: *const i32,
    len: usize,
    rounds: usize,
) -> i32 {
    let arr = unsafe { slice::from_raw_parts(arr_ptr, len) };
    let mut h: i32 = 0x12345678u32 as i32;
    for _ in 0..rounds {
        for i in 0..len {
            let v = arr[i];
            h = h.wrapping_mul(1664525).wrapping_add(v ^ 1013904223);
            h = h ^ ((h as u32) >> 13) as i32;
        }
    }
    h
}
