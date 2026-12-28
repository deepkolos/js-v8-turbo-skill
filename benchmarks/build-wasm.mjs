#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifest = path.join(__dirname, 'rust-wasm', 'Cargo.toml');
const targetWasm = path.join(__dirname, 'rust-wasm', 'target', 'wasm32-unknown-unknown', 'release', 'v8_skill_bench_wasm.wasm');
const outDir = path.join(__dirname, 'dist');
const outWasm = path.join(outDir, 'bench.wasm');

fs.mkdirSync(outDir, { recursive: true });

const build = spawnSync('cargo', ['build', '--manifest-path', manifest, '--target', 'wasm32-unknown-unknown', '--release'], {
  stdio: 'inherit',
});
if (build.status !== 0) process.exit(build.status ?? 1);

fs.copyFileSync(targetWasm, outWasm);

const opt = spawnSync('wasm-opt', ['-O3', outWasm, '-o', outWasm], { stdio: 'inherit' });
if (opt.error) {
  console.warn('wasm-opt not found; keeping cargo release wasm directly.');
} else if (opt.status !== 0) {
  process.exit(opt.status ?? 1);
}

console.log(`Built ${outWasm} (${fs.statSync(outWasm).size} bytes)`);
