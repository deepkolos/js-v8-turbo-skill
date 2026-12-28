#!/usr/bin/env node
/**
 * Clean ABBA Benchmark Runner: Naive JS vs Skill-Optimized JS vs Rust WASM
 *
 * Follows the `v8-natives-perf` guardrails:
 *   - Default mode runs CLEAN V8 (no `--allow-natives-syntax` or `--trace-deopt`)
 *     using randomized/balanced ABBA-style rounds after warmup.
 *   - `--diagnose` spawns a separate child process WITH `--allow-natives-syntax`
 *     and `--trace-deopt-verbose` to verify the V8 internals & deopt signatures.
 *   - `--json` outputs machine-readable results.
 *   - `--case=<id>` runs a single case.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createBenchCases } from './cases/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.join(__dirname, 'dist', 'bench.wasm');

const opts = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    return m ? [m[1], m[2] ?? '1'] : [a, '1'];
  })
);

function loadWasm() {
  if (!fs.existsSync(wasmPath)) {
    throw new Error(`Missing ${wasmPath}. Run: node benchmarks/build-wasm.mjs`);
  }
  const bytes = fs.readFileSync(wasmPath);
  const mod = new WebAssembly.Module(bytes);
  return new WebAssembly.Instance(mod, {});
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function measureVariant(c, variant, reps) {
  const fn = c[variant];
  let last;
  let totalMs = 0;
  for (let i = 0; i < reps; i++) {
    c.reset?.(variant);
    const t0 = performance.now();
    last = fn();
    totalMs += performance.now() - t0;
  }
  return { ms: totalMs / reps, result: last };
}

function runInternalDiagnose() {
  const wasm = loadWasm();
  const cases = createBenchCases(wasm).filter((c) => !opts.case || c.id === opts.case);
  const report = {};
  for (const c of cases) {
    // Warm up each variant briefly so V8 collects feedback & compiles
    for (let i = 0; i < 4; i++) {
      c.naive();
      c.optimized();
      c.wasm();
    }
    report[c.id] = c.inspectNatives();
  }
  console.log('__NATIVES_JSON__' + JSON.stringify(report));
}

function runDiagnoseSubprocess() {
  const deoptLog = path.join(os.tmpdir(), 'v8-turbo-skill-bench-deopt.log');
  try { fs.rmSync(deoptLog, { force: true }); } catch {}

  const args = [
    '--allow-natives-syntax',
    '--trace-deopt',
    '--trace-deopt-verbose',
    '--redirect-code-traces',
    `--redirect-code-traces-to=${deoptLog}`,
    fileURLToPath(import.meta.url),
    '--internal-diagnose',
    ...(opts.case ? [`--case=${opts.case}`] : []),
  ];
  const res = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (res.status !== 0) {
    console.error('Diagnose subprocess failed:', res.stderr);
    return;
  }
  const line = (res.stdout || '').split('\n').find((l) => l.startsWith('__NATIVES_JSON__'));
  const natives = line ? JSON.parse(line.slice('__NATIVES_JSON__'.length)) : {};

  console.log('\n=== V8 Natives Internals Verification (--allow-natives-syntax) ===');
  for (const [id, info] of Object.entries(natives)) {
    console.log(`- ${id}: ${JSON.stringify(info)}`);
  }

  if (fs.existsSync(deoptLog)) {
    const raw = fs.readFileSync(deoptLog, 'utf8').split('\n');
    const deopts = new Map();
    for (let i = 0; i < raw.length; i++) {
      const m = /\[bailout \(kind: ([^,]+), reason: ([^)]+)\): begin\. deoptimizing [^<]+<JSFunction ([^\s(]*)[^>]+>, [^<]+<Code ([^>]+)>, opt id \d+, bytecode offset (\d+)/.exec(raw[i]);
      if (!m) continue;
      const [, kind, reason, fn, tier] = m;
      const name = fn || '(anon)';
      if (!/naive|step|mix|mat4|bench|buildCase/i.test(name)) continue;
      const k = `${name} [${tier} ${kind}: ${reason}]`;
      deopts.set(k, (deopts.get(k) || 0) + 1);
    }
    console.log(`\nVerbose Deopt Summary (log: ${deoptLog}):`);
    if (deopts.size === 0) {
      console.log('  (0 deopts in benchmark functions)');
    } else {
      for (const [k, cnt] of [...deopts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
        console.log(`  ${String(cnt).padStart(3)}x  ${k}`);
      }
    }
  }
}

function runCleanBenchmarks() {
  const wasm = loadWasm();
  const cases = createBenchCases(wasm).filter((c) => !opts.case || c.id === opts.case);
  if (cases.length === 0) {
    console.error(`No matching benchmark case for --case=${opts.case}`);
    process.exit(1);
  }

  const rounds = Math.max(2, Number(opts.rounds ?? 6));
  const warmup = Math.max(2, Number(opts.warmup ?? 4));
  const reps = Math.max(1, Number(opts.reps ?? 5));

  // Balanced order across rounds (A-B-C, C-B-A, B-C-A, A-C-B, ...) to cancel drift
  const orders = [
    ['naive', 'optimized', 'wasm'],
    ['wasm', 'optimized', 'naive'],
    ['optimized', 'wasm', 'naive'],
    ['naive', 'wasm', 'optimized'],
  ];

  const results = [];

  for (const c of cases) {
    // 1. Correctness check first
    c.reset?.('naive');
    const rNaive = c.naive();
    c.reset?.('optimized');
    const rOpt = c.optimized();
    c.reset?.('wasm');
    const rWasm = c.wasm();
    if (!c.verify(rNaive, rOpt) || !c.verify(rNaive, rWasm)) {
      throw new Error(
        `Result mismatch in "${c.id}": naive=${rNaive}, optimized=${rOpt}, wasm=${rWasm}`
      );
    }

    // 2. Warmup all three variants so TurboFan / Liftoff+TurboFan Wasm settle
    for (let w = 0; w < warmup; w++) {
      c.reset?.('naive'); c.naive();
      c.reset?.('optimized'); c.optimized();
      c.reset?.('wasm'); c.wasm();
    }

    // 3. Balanced multi-round measurement
    const samples = { naive: [], optimized: [], wasm: [] };
    for (let r = 0; r < rounds; r++) {
      const order = orders[r % orders.length];
      for (const variant of order) {
        const { ms, result } = measureVariant(c, variant, reps);
        if (!c.verify(rNaive, result)) {
          throw new Error(`Runtime drift mismatch in "${c.id}" (${variant}): ${result} vs ${rNaive}`);
        }
        samples[variant].push(ms);
      }
    }

    const naiveMs = median(samples.naive);
    const optMs = median(samples.optimized);
    const wasmMs = median(samples.wasm);

    results.push({
      id: c.id,
      title: c.title,
      source: c.source,
      workUnit: c.workUnit,
      naiveMs,
      optMs,
      wasmMs,
      optSpeedupOverNaive: naiveMs / optMs,
      wasmSpeedupOverNaive: naiveMs / wasmMs,
      optVsWasmRatio: optMs / wasmMs,
    });
  }

  if (opts.json) {
    console.log(JSON.stringify({
      node: process.version,
      v8: process.versions.v8,
      platform: `${os.platform()}-${os.arch()}`,
      cpu: os.cpus()[0]?.model || 'unknown',
      rounds,
      reps,
      results,
    }, null, 2));
    return;
  }

  console.log(`Environment: Node ${process.version} | V8 ${process.versions.v8} | ${os.platform()}-${os.arch()} | ${os.cpus()[0]?.model || 'unknown'}`);
  console.log(`Protocol: Clean V8 (no natives/deopt flags), ${warmup} warmup runs, ${rounds} balanced rounds × ${reps} reps (median ms/call)\n`);

  const header =
    '| Case | Naive JS (ms) | Skill-Opt JS (ms) | Rust WASM (ms) | Opt JS / Naive | Rust WASM / Naive | Opt JS vs WASM |';
  const sep =
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: |';
  console.log(header);
  console.log(sep);

  for (const r of results) {
    const gap = r.optVsWasmRatio <= 1.0
      ? `+${Math.round((1 / r.optVsWasmRatio - 1) * 100)}% faster JS`
      : `-${Math.round((1 - 1 / r.optVsWasmRatio) * 100)}% vs WASM`;
    console.log(
      `| \`${r.id}\` | ${r.naiveMs.toFixed(3)} | ${r.optMs.toFixed(3)} | ${r.wasmMs.toFixed(3)} | **+${Math.round((r.optSpeedupOverNaive - 1) * 100)}%** | +${Math.round((r.wasmSpeedupOverNaive - 1) * 100)}% | ${gap} |`
    );
  }

  if (opts.diagnose) {
    runDiagnoseSubprocess();
  }
}

if (opts['internal-diagnose']) {
  runInternalDiagnose();
} else {
  runCleanBenchmarks();
}
