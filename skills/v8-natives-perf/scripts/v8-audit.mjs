#!/usr/bin/env node
/**
 * V8 Natives + Verbose Deopt + CPU Profiler Audit Script
 *
 * Supports two modes:
 *   1. Browser / WebGL mode (Playwright + CDP Profiler):
 *      node v8-audit.mjs --url=http://127.0.0.1:4173/ [--warm-ms=3000] [--window-ms=3000]
 *      node v8-audit.mjs --origin=http://127.0.0.1:4173 --paths=/case-a/,/case-b/
 *      node v8-audit.mjs --origin=http://127.0.0.1:4173 --cases=harbor-after-rain --mode=wasm
 *
 *   2. Node.js mode (no Playwright required):
 *      node v8-audit.mjs --node-entry=./bench.mjs [--deopt-filter="..."] [-- <script args>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

function parseArgs(rawArgs) {
  const dashIdx = rawArgs.indexOf('--');
  const ownArgs = dashIdx === -1 ? rawArgs : rawArgs.slice(0, dashIdx);
  const passthroughArgs = dashIdx === -1 ? [] : rawArgs.slice(dashIdx + 1);
  const opts = {};
  for (const arg of ownArgs) {
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    const m = /^--([^=]+)(?:=(.*))?$/.exec(arg);
    if (m) opts[m[1]] = m[2] ?? '1';
  }
  return { opts, passthroughArgs };
}

function printHelp() {
  console.log(`V8 Natives + Verbose Deopt + CPU Profiler Audit Script

Browser mode (Playwright + CDP Profiler):
  node v8-audit.mjs --url=<http-url> [options]
  node v8-audit.mjs --origin=<http-origin> --paths=/a/,/b/ [options]
  node v8-audit.mjs --origin=<http-origin> --cases=case-a,case-b [--mode=wasm] [options]

Node.js mode (no Playwright required):
  node v8-audit.mjs --node-entry=<path/to/script.mjs> [options] [-- <entry args>]

Options:
  --url=<url>                Single URL to profile (comma-separated URLs also supported)
  --origin=<origin>          Base origin when using --paths or --cases (default: http://127.0.0.1:4173)
  --paths=<p1,p2>            Comma-separated URL paths relative to --origin
  --cases=<c1,c2>            Legacy case IDs mapped to <origin>/<id>/<mode>/
  --mode=<mode>              Path segment used with --cases (default: wasm)
  --warm-ms=<ms>             Warmup delay before profiling (default: 3000)
  --window-ms=<ms>           CDP profiling capture window in ms (default: 3000)
  --interval-us=<us>         CDP CPU Profiler sampling interval in µs (default: 50)
  --viewport=<WxH>           Browser viewport size (default: 1280x720)
  --dpr=<n>                  Device scale factor (default: 1)
  --focus=<fn1,fn2>          Comma-separated function names for focused call-stack breakdown
  --deopt-filter=<regex>     Regex filter for function names in verbose deopt summary (default: all)
  --inspect-expr=<js>        Optional JS expression evaluated in page to return custom V8 internals
  --angle=<backend>          ANGLE backend (default: metal on darwin, omitted elsewhere)
  --no-gpu-flags             Disable WebGL/ANGLE Chromium launch flags
  --top=<n>                  Number of top entries to print per section (default: 10)
  --out-dir=<dir>            Directory for raw deopt logs (default: <tmpdir>/v8-natives-audit)
  --node-entry=<file>        Run a local Node.js script under V8 natives + verbose deopt + --cpu-prof
  --help, -h                 Show this help message
`);
}

function parseDeoptLog(deoptLog, filterRegex) {
  const deoptMap = new Map();
  let totalDeopts = 0;
  let matchedDeopts = 0;
  if (!fs.existsSync(deoptLog)) return { totalDeopts, matchedDeopts, deoptMap };

  const lines = fs.readFileSync(deoptLog, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /\[bailout \(kind: ([^,]+), reason: ([^)]+)\): begin\. deoptimizing [^<]+<JSFunction ([^\s(]*)[^>]+>, [^<]+<Code ([^>]+)>, opt id \d+, bytecode offset (\d+)/.exec(lines[i]);
    if (!m) continue;
    totalDeopts++;
    const [, kind, reason, rawFn, tier, bcOff] = m;
    const fn = rawFn || '(anon)';
    if (filterRegex && !filterRegex.test(fn)) continue;
    matchedDeopts++;
    const locLine = (lines[i + 1] || '').trim().replace(/^;;; deoptimize at /, '');
    const key = `${fn} @bc${bcOff} [${tier} ${kind}: ${reason}]${locLine ? ' -> ' + locLine.slice(0, 100) : ''}`;
    deoptMap.set(key, (deoptMap.get(key) || 0) + 1);
  }
  return { totalDeopts, matchedDeopts, deoptMap };
}

function summarizeCpuProfile(profile, focusNames) {
  const nodes = new Map();
  const parent = new Map();
  for (const n of profile.nodes || []) {
    nodes.set(n.id, n);
    if (n.children) {
      for (const c of n.children) parent.set(c, n.id);
    }
  }
  const samples = profile.samples || [];
  const deltas = profile.timeDeltas || [];
  let activeUs = 0;
  let focusUs = 0;
  const activeSelf = new Map();
  const focusSelf = new Map();

  for (let i = 0; i < samples.length; i++) {
    const nid = samples[i];
    const dt = deltas[i] || 0;
    const node = nodes.get(nid);
    if (!node) continue;
    const cf = node.callFrame || {};
    const fn = cf.functionName || '(anon)';
    if (fn === '(idle)') continue;

    activeUs += dt;
    const locKey = `${fn} (${cf.lineNumber ?? 0}:${cf.columnNumber ?? 0})`;
    activeSelf.set(locKey, (activeSelf.get(locKey) || 0) + dt);

    if (focusNames.size > 0) {
      let cur = nid;
      let inFocus = false;
      while (cur !== undefined) {
        const curFn = nodes.get(cur)?.callFrame?.functionName || '';
        if (focusNames.has(curFn) || [...focusNames].some((f) => curFn.endsWith(`.${f}`))) {
          inFocus = true;
          break;
        }
        cur = parent.get(cur);
      }
      if (inFocus) {
        focusUs += dt;
        focusSelf.set(locKey, (focusSelf.get(locKey) || 0) + dt);
      }
    }
  }

  return { activeUs, focusUs, activeSelf, focusSelf };
}

function resolveChromium() {
  const searchStarts = [
    process.cwd(),
    path.dirname(new URL(import.meta.url).pathname),
  ];
  const candidates = ['playwright', '@playwright/test', 'playwright-core'];
  for (const startDir of searchStarts) {
    const req = createRequire(path.join(startDir, 'package.json'));
    for (const pkg of candidates) {
      try {
        const mod = req(pkg);
        if (mod?.chromium) return mod.chromium;
      } catch {}
    }
  }
  throw new Error(
    'Could not resolve Playwright (`playwright`, `@playwright/test`, or `playwright-core`) from current working directory. ' +
    'Install Playwright in your project or use `--node-entry=<script>` for Node.js workloads.'
  );
}

function runNodeAudit(opts, passthroughArgs, tmpDir, filterRegex, topN) {
  const entry = path.resolve(opts['node-entry']);
  if (!fs.existsSync(entry)) {
    console.error(`Node entry not found: ${entry}`);
    process.exit(1);
  }
  const stem = path.basename(entry).replace(/[^a-zA-Z0-9._-]/g, '_');
  const deoptLog = path.join(tmpDir, `deopt-node-${stem}.log`);
  const profName = `cpu-node-${stem}.cpuprofile`;
  const profPath = path.join(tmpDir, profName);
  try { fs.rmSync(deoptLog, { force: true }); } catch {}
  try { fs.rmSync(profPath, { force: true }); } catch {}

  const nodeArgs = [
    '--allow-natives-syntax',
    '--trace-deopt',
    '--trace-deopt-verbose',
    '--redirect-code-traces',
    `--redirect-code-traces-to=${deoptLog}`,
    '--cpu-prof',
    `--cpu-prof-dir=${tmpDir}`,
    `--cpu-prof-name=${profName}`,
    entry,
    ...passthroughArgs,
  ];

  const t0 = performance.now();
  const res = spawnSync(process.execPath, nodeArgs, { stdio: 'inherit' });
  const wallMs = performance.now() - t0;

  console.log(`\n=== Node Audit: ${entry} | exit=${res.status ?? 1} | wall=${wallMs.toFixed(1)}ms ===`);

  if (fs.existsSync(profPath)) {
    const profile = JSON.parse(fs.readFileSync(profPath, 'utf8'));
    const focusNames = new Set((opts.focus || '').split(',').map((s) => s.trim()).filter(Boolean));
    const { activeUs, focusUs, activeSelf, focusSelf } = summarizeCpuProfile(profile, focusNames);
    console.log(`Active CPU: ${(activeUs / 1000).toFixed(2)} ms${focusNames.size ? ` | Focused: ${(focusUs / 1000).toFixed(2)} ms` : ''}`);
    const mapToPrint = focusNames.size > 0 && focusSelf.size > 0 ? focusSelf : activeSelf;
    console.log(focusNames.size > 0 && focusSelf.size > 0 ? 'Top Focused Self-Time:' : 'Top Active Self-Time:');
    for (const [k, us] of [...mapToPrint.entries()].sort((a, b) => b[1] - a[1]).slice(0, topN)) {
      console.log(`  ${(us / 1000).toFixed(3).padStart(8)} ms  ${k}`);
    }
  }

  const { totalDeopts, matchedDeopts, deoptMap } = parseDeoptLog(deoptLog, filterRegex);
  console.log(`Deopts (${matchedDeopts} matched / ${totalDeopts} total; full log: ${deoptLog}):`);
  for (const [k, cnt] of [...deoptMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, topN)) {
    console.log(`  ${String(cnt).padStart(3)}x  ${k}`);
  }
  process.exit(res.status ?? 0);
}

async function main() {
  const { opts, passthroughArgs } = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const tmpDir = path.resolve(opts['out-dir'] || path.join(os.tmpdir(), 'v8-natives-audit'));
  fs.mkdirSync(tmpDir, { recursive: true });

  const topN = Math.max(1, Number(opts.top ?? 10));
  const filterRegex = opts['deopt-filter'] ? new RegExp(opts['deopt-filter'], 'i') : null;

  if (opts['node-entry']) {
    runNodeAudit(opts, passthroughArgs, tmpDir, filterRegex, topN);
    return;
  }

  const origin = (opts.origin ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
  const mode = opts.mode ?? 'wasm';
  const warmMs = Number(opts['warm-ms'] ?? 3000);
  const windowMs = Number(opts['window-ms'] ?? 3000);
  const intervalUs = Number(opts['interval-us'] ?? 50);
  const dpr = Number(opts.dpr ?? 1);
  const [vw, vh] = (opts.viewport ?? '1280x720').split('x').map(Number);
  const focusNames = new Set(
    (opts.focus ?? 'render,renderScene,executeWasmFastBatch,renderObjects,renderObject,renderBufferDirect,projectObject')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const targets = [];
  if (opts.url) {
    for (const rawUrl of opts.url.split(',').map((s) => s.trim()).filter(Boolean)) {
      targets.push({ label: rawUrl, url: rawUrl, warm: warmMs });
    }
  } else if (opts.paths) {
    for (const p of opts.paths.split(',').map((s) => s.trim()).filter(Boolean)) {
      const normalized = p.startsWith('/') ? p : `/${p}`;
      targets.push({ label: normalized, url: `${origin}${normalized}`, warm: warmMs });
    }
  } else if (opts.cases) {
    for (const id of opts.cases.split(',').map((s) => s.trim()).filter(Boolean)) {
      targets.push({ label: `${id} (${mode})`, url: `${origin}/${id}/${mode}/`, warm: warmMs });
    }
  } else {
    printHelp();
    process.exit(1);
  }

  const chromium = resolveChromium();
  const gpuFlags = opts['no-gpu-flags']
    ? []
    : [
        ...(opts.angle
          ? ['--use-gl=angle', `--use-angle=${opts.angle}`]
          : process.platform === 'darwin'
            ? ['--use-gl=angle', '--use-angle=metal']
            : []),
        '--enable-webgl',
        '--ignore-gpu-blocklist',
      ];

  for (let idx = 0; idx < targets.length; idx++) {
    const target = targets[idx];
    const slug = target.label.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_|_$/g, '') || `target-${idx}`;
    const deoptLog = path.join(tmpDir, `deopt-${slug}.log`);
    try { fs.rmSync(deoptLog, { force: true }); } catch {}

    const browser = await chromium.launch({
      headless: true,
      args: [
        ...gpuFlags,
        '--no-sandbox',
        `--js-flags=--allow-natives-syntax --trace-deopt --trace-deopt-verbose --redirect-code-traces --redirect-code-traces-to=${deoptLog}`,
      ],
    });

    try {
      const page = await browser.newPage({
        viewport: { width: vw || 1280, height: vh || 720 },
        deviceScaleFactor: dpr || 1,
      });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: intervalUs });

      await page.goto(target.url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(target.warm);

      await page.evaluate(() => {
        window.__v8AuditFrames = 0;
        const tick = () => {
          window.__v8AuditFrames++;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const f0 = await page.evaluate(() => window.__v8AuditFrames);
      await cdp.send('Profiler.start');
      await page.waitForTimeout(windowMs);
      const { profile } = await cdp.send('Profiler.stop');
      const f1 = await page.evaluate(() => window.__v8AuditFrames);
      const frames = Math.max(1, f1 - f0);

      const inspectExpr = opts['inspect-expr'] || '';
      const nativesAudit = await page.evaluate((customExpr) => {
        const kindOf = (a) => {
          if (!Array.isArray(a)) return a?.constructor?.name || typeof a;
          return (
            (eval('%HasSmiElements(a)') ? 'SMI' : eval('%HasDoubleElements(a)') ? 'DBL' : eval('%HasObjectElements(a)') ? 'OBJ' : 'OTH') +
            (eval('%HasHoleyElements(a)') ? '_H' : '_P')
          );
        };

        const ren = window.__DEMO_RENDERER || window.__renderer || window.renderer;
        const g = window.__game;
        const scenes = [];
        if (window.__scene) scenes.push(window.__scene);
        if (g?.renderer?.scene) scenes.push(g.renderer.scene);
        if (g?.renderer?.vmScene) scenes.push(g.renderer.vmScene);
        if (ren?.activeSceneRoot) scenes.push(ren.activeSceneRoot);

        const mat4Kinds = {};
        let objs = 0;
        let dictObjs = 0;
        for (const sc of scenes) {
          sc.traverse?.((o) => {
            objs++;
            if (!eval('%HasFastProperties(o)')) dictObjs++;
            for (const mk of ['matrix', 'matrixWorld', 'bindMatrix', 'bindMatrixInverse']) {
              if (o[mk]?.elements) {
                const kd = kindOf(o[mk].elements);
                mat4Kinds[kd] = (mat4Kinds[kd] || 0) + 1;
              }
            }
          });
        }

        const canvas = [...document.querySelectorAll('canvas')].find((c) => c.width > 16 && c.height > 16);
        const glErr = canvas?.getContext('webgl2')?.getError?.() ?? canvas?.getContext('webgl')?.getError?.() ?? 0;

        let custom = undefined;
        if (customExpr) {
          try {
            custom = eval(customExpr);
          } catch (e) {
            custom = { error: String(e) };
          }
        }

        return {
          objs,
          dictObjs,
          mat4Kinds,
          renFast: ren ? eval('%HasFastProperties(ren)') : null,
          glErr,
          ...(custom !== undefined ? { custom } : {}),
        };
      }, inspectExpr);

      await browser.close();

      const { activeUs, focusUs, activeSelf, focusSelf } = summarizeCpuProfile(profile, focusNames);
      const { totalDeopts, matchedDeopts, deoptMap } = parseDeoptLog(deoptLog, filterRegex);

      const focusSummary = focusUs > 0 ? ` | Focused=${(focusUs / 1000 / frames).toFixed(2)}ms/f` : '';
      console.log(`\n=== ${target.label} | Active=${(activeUs / 1000 / frames).toFixed(2)}ms/f${focusSummary} | ${frames}f | glErr=${nativesAudit.glErr} ===`);
      if (nativesAudit.objs > 0 || nativesAudit.renFast !== null || nativesAudit.custom !== undefined) {
        console.log('V8 Internals:', JSON.stringify(nativesAudit));
      }

      const selfMap = focusSelf.size > 0 ? focusSelf : activeSelf;
      console.log(focusSelf.size > 0 ? 'Top Focused Self-Time:' : 'Top Active Self-Time:');
      for (const [k, us] of [...selfMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, topN)) {
        console.log(`  ${(us / 1000 / frames).toFixed(4).padStart(7)} ms/f  ${k}`);
      }

      console.log(`Deopts (${matchedDeopts} matched / ${totalDeopts} total; full log: ${deoptLog}):`);
      for (const [k, cnt] of [...deoptMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, topN)) {
        console.log(`  ${String(cnt).padStart(3)}x  ${k}`);
      }
    } catch (err) {
      console.error(`[${target.label}] audit error:`, err.message);
      await browser.close();
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
