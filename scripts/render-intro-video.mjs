#!/usr/bin/env node
/**
 * Deterministic 1080p 60fps Intro Video Generator for `js-v8-turbo-skill`
 *
 * Uses headless Google Chrome (via CDP) to render a crisp HTML/Canvas animation
 * frame-by-frame at exact virtual timestamps (zero dropped frames, zero jitter),
 * then encodes H.264 MP4 + WebM + poster PNG via ffmpeg.
 *
 * Usage:
 *   node scripts/render-intro-video.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outDir = path.join(repoRoot, 'docs', 'assets');
fs.mkdirSync(outDir, { recursive: true });

const WIDTH = 1280;
const HEIGHT = 720;
const FPS = 30;
const DURATION_S = 14.0;
const TOTAL_FRAMES = Math.round(DURATION_S * FPS);

const CHROME_PATH = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
].find((p) => fs.existsSync(p));

if (!CHROME_PATH) {
  console.error('Could not find Chrome/Edge executable.');
  process.exit(1);
}

const STAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${WIDTH}px;
    height: ${HEIGHT}px;
    overflow: hidden;
    background: #0b0d14;
    font-family: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    color: #eef0f5;
  }
  canvas { display: block; width: ${WIDTH}px; height: ${HEIGHT}px; }
</style>
</head>
<body>
<canvas id="c" width="${WIDTH}" height="${HEIGHT}"></canvas>
<script>
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const W = ${WIDTH}, H = ${HEIGHT};

const BG = '#0b0d14';
const DEEP = '#07080d';
const CARD = '#11141c';
const RAISED = '#1a1e28';
const BORDER = 'rgba(238,240,245,0.09)';
const BORDER_STRONG = 'rgba(238,240,245,0.16)';
const TEXT = '#eef0f5';
const TEXT2 = '#a3a9b8';
const MUTED = '#7a8296';
const ACCENT = '#3b82f6';
const GREEN = '#4cc38a';
const RED = '#e5484d';
const AMBER = '#e3b341';

const SANS = '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const MONO = '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace';

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a, b, t) => a + (b - a) * t;
const easeOut = (t) => 1 - Math.pow(1 - clamp(t), 3);
const easeInOut = (t) => {
  t = clamp(t);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
const seg = (t, t0, t1) => clamp((t - t0) / (t1 - t0));

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawGrid() {
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);
  // Subtle technical blueprint grid
  ctx.strokeStyle = 'rgba(238,240,245,0.032)';
  ctx.lineWidth = 1;
  for (let x = 64; x < W; x += 64) {
    ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke();
  }
  for (let y = 64; y < H; y += 64) {
    ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke();
  }
}

function drawTopBar(t, stepLabel) {
  ctx.fillStyle = DEEP;
  ctx.fillRect(0, 0, W, 52);
  ctx.fillStyle = BORDER;
  ctx.fillRect(0, 51, W, 1);

  // Left brand mark
  ctx.fillStyle = ACCENT;
  roundRect(40, 17, 18, 18, 4);
  ctx.fill();
  ctx.fillStyle = '#07080d';
  ctx.font = '600 11px ' + MONO;
  ctx.fillText('V8', 42.5, 30);

  ctx.fillStyle = TEXT;
  ctx.font = '500 14px ' + SANS;
  ctx.fillText('v8-natives-perf', 68, 31);

  ctx.fillStyle = MUTED;
  ctx.font = '400 13px ' + MONO;
  ctx.fillText('deepkolos/js-v8-turbo-skill', 196, 31);

  // Right stage indicator
  ctx.textAlign = 'right';
  ctx.fillStyle = TEXT2;
  ctx.font = '400 12px ' + MONO;
  ctx.fillText(stepLabel, W - 40, 30);
  ctx.textAlign = 'left';

  // Progress hairline
  ctx.fillStyle = ACCENT;
  ctx.fillRect(0, 50, W * clamp(t / ${DURATION_S}), 2);
}

// Scene 1 (0.0 -> 3.2s): Title + Problem Statement + Diagnostic Terminal
function drawScene1(t, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;

  const p1 = easeOut(seg(t, 0.1, 0.8));
  const p2 = easeOut(seg(t, 0.5, 1.3));
  const p3 = easeOut(seg(t, 1.0, 2.2));

  // Left column: crisp editorial headline
  const lx = 56;
  ctx.fillStyle = ACCENT;
  ctx.font = '500 13px ' + MONO;
  ctx.fillText('Agent skill for V8 JIT performance', lx, 148 + (1 - p1) * 14);

  ctx.fillStyle = TEXT;
  ctx.font = '500 44px ' + SANS;
  ctx.fillText('Fix V8 deopts before', lx, 206 + (1 - p1) * 18);
  ctx.fillText('rewriting in Rust.', lx, 258 + (1 - p1) * 18);

  ctx.globalAlpha = alpha * p2;
  ctx.fillStyle = TEXT2;
  ctx.font = '400 17px ' + SANS;
  ctx.fillText('Diagnose hidden-class splits, elements-kind contagion,', lx, 310);
  ctx.fillText('megamorphic ICs, and GC churn with V8 natives syntax,', lx, 336);
  ctx.fillText('verbose deopt traces, and clean ABBA CPU profiling.', lx, 362);

  // Install pill
  roundRect(lx, 404, 430, 44, 8);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.strokeStyle = BORDER_STRONG;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = MUTED;
  ctx.font = '400 14px ' + MONO;
  ctx.fillText('$', lx + 16, 431);
  ctx.fillStyle = TEXT;
  ctx.fillText('npx skills add deepkolos/js-v8-turbo-skill', lx + 34, 431);

  // 3 quiet stat blocks at bottom left
  const stats = [
    ['2.8× – 28.2×', 'Mobile WebView wins'],
    ['1.49× – 2.92×', 'Real OSS libraries'],
    ['3,413 + 654', 'Upstream specs green'],
  ];
  for (let i = 0; i < stats.length; i++) {
    const sx = lx + i * 176;
    ctx.fillStyle = TEXT;
    ctx.font = '500 17px ' + MONO;
    ctx.fillText(stats[i][0], sx, 514);
    ctx.fillStyle = MUTED;
    ctx.font = '400 12px ' + SANS;
    ctx.fillText(stats[i][1], sx, 536);
  }

  // Right column: live diagnostic terminal card
  ctx.globalAlpha = alpha * p2;
  const tx = 596, ty = 112, tw = 628, th = 490;
  roundRect(tx, ty, tw, th, 10);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.strokeStyle = BORDER_STRONG;
  ctx.stroke();

  // Terminal header
  ctx.fillStyle = RAISED;
  roundRect(tx, ty, tw, 36, 10);
  ctx.fill();
  ctx.fillRect(tx, ty + 24, tw, 12);
  ctx.fillStyle = BORDER;
  ctx.fillRect(tx, ty + 36, tw, 1);

  ctx.fillStyle = MUTED;
  ctx.font = '400 12px ' + MONO;
  ctx.fillText('v8-audit.mjs  —  --allow-natives-syntax  --trace-deopt-verbose', tx + 16, ty + 23);

  const lines = [
    { text: '$ node skills/v8-natives-perf/scripts/v8-audit.mjs \\\\', color: TEXT },
    { text: '    --node-entry=./workload.mjs --top=6', color: TEXT2 },
    { text: '', color: TEXT },
    { text: 'V8 Internals (--allow-natives-syntax):', color: ACCENT },
    { text: '  %HasFastProperties(cstItem)      -> false  [Dictionary Mode]', color: RED },
    { text: '  %HasObjectElements(mat4.el)      -> true   [DBL_P -> OBJ_P]', color: RED },
    { text: '  %HaveSameMap(entity[0], [1])     -> false  [8 Maps: Megamorphic]', color: RED },
    { text: '', color: TEXT },
    { text: 'Verbose Deopts (--trace-deopt-verbose):', color: ACCENT },
    { text: '  23x  lex      [TURBOFAN deopt-eager: generic named access]', color: AMBER },
    { text: '  22x  parse    [TURBOFAN deopt-eager: generic named access]', color: AMBER },
    { text: '  19x  parseXml [TURBOFAN deopt-eager: wrong map]', color: AMBER },
    { text: '', color: TEXT },
    { text: 'After skill pass (clean ABBA profile, 0 natives flags):', color: GREEN },
    { text: '  Dictionary-mode objects          160  ->  0', color: GREEN },
    { text: '  Hot-loop TurboFan eager deopts    45x ->  0x', color: GREEN },
    { text: '  Output parity & full test suite       PASS', color: GREEN },
  ];

  const visibleCount = Math.floor(lerp(2, lines.length + 0.9, p3));
  ctx.font = '400 13px ' + MONO;
  for (let i = 0; i < Math.min(lines.length, visibleCount); i++) {
    ctx.fillStyle = lines[i].color;
    ctx.fillText(lines[i].text, tx + 20, ty + 68 + i * 24);
  }

  ctx.restore();
}

// Scene 2 (3.2 -> 7.6s): Mobile Android WebView Benchmarks (Naive JS vs Skill-Opt JS vs Rust WASM)
function drawScene2(t, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;

  const lt = t - 3.2;
  const headerP = easeOut(seg(lt, 0.0, 0.6));
  const barsP = easeInOut(seg(lt, 0.4, 2.2));

  ctx.fillStyle = ACCENT;
  ctx.font = '500 13px ' + MONO;
  ctx.fillText('01 / Mobile Android System WebView (Snapdragon 8 Elite · Chrome 134 · V8 13.4)', 56, 102 + (1 - headerP) * 10);

  ctx.fillStyle = TEXT;
  ctx.font = '500 32px ' + SANS;
  ctx.fillText('Skill-optimized JS matches Rust WASM on 3 of 5 v8.dev traps', 56, 144 + (1 - headerP) * 12);

  // Legend
  const legY = 176;
  const legend = [
    { label: 'Naive JS (V8 trap)', color: '#475066' },
    { label: 'Skill-Optimized JS', color: ACCENT },
    { label: 'Rust WASM (-O3 + wasm-opt)', color: GREEN },
  ];
  let lx = 56;
  ctx.font = '400 13px ' + SANS;
  for (const item of legend) {
    ctx.fillStyle = item.color;
    roundRect(lx, legY - 10, 12, 12, 3);
    ctx.fill();
    ctx.fillStyle = TEXT2;
    ctx.fillText(item.label, lx + 18, legY);
    lx += ctx.measureText(item.label).width + 44;
  }

  // Main chart card
  const cx = 56, cy = 198, cw = 1168, ch = 468;
  roundRect(cx, cy, cw, ch, 10);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.strokeStyle = BORDER_STRONG;
  ctx.stroke();

  const cases = [
    { id: 'dict-mode-draw-dispatch', sub: 'delete + spreads -> fixed pool', naive: 15.713, opt: 0.558, wasm: 0.625, speedup: '28.18×', note: '1.12× faster than WASM' },
    { id: 'megamorphic-shape-ic',    sub: '8 Maps -> monomorphic class',    naive: 16.368, opt: 0.778, wasm: 0.880, speedup: '21.05×', note: '1.13× faster than WASM' },
    { id: 'int32-smi-hash',          sub: 'closure + overflow -> Math.imul', naive: 17.935, opt: 2.360, wasm: 2.358, speedup: '7.60×',  note: '1.00× WASM parity' },
    { id: 'elements-kind-mat4',      sub: 'OBJ_P -> Float64Array unrolled', naive: 8.418,  opt: 1.175, wasm: 0.823, speedup: '7.16×',  note: '1.43× of WASM' },
    { id: 'holey-vs-packed-array',   sub: 'HOLEY_ELEMENTS -> DBL_P',        naive: 4.953,  opt: 1.755, wasm: 1.585, speedup: '2.82×',  note: '1.11× of WASM' },
  ];

  const maxMs = 19.0;
  const barX = cx + 278;
  const barMaxW = 630;
  const rowH = 86;

  // Vertical reference lines
  ctx.font = '400 11px ' + MONO;
  for (const tick of [0, 5, 10, 15]) {
    const gx = barX + (tick / maxMs) * barMaxW;
    ctx.strokeStyle = 'rgba(238,240,245,0.06)';
    ctx.beginPath(); ctx.moveTo(gx, cy + 16); ctx.lineTo(gx, cy + ch - 30); ctx.stroke();
    ctx.fillStyle = MUTED;
    ctx.fillText(tick + ' ms', gx - 12, cy + ch - 12);
  }

  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const ry = cy + 26 + i * rowH;
    const rowP = easeOut(seg(lt, 0.35 + i * 0.14, 1.35 + i * 0.14));

    if (i > 0) {
      ctx.fillStyle = BORDER;
      ctx.fillRect(cx + 20, ry - 10, cw - 40, 1);
    }

    // Label
    ctx.fillStyle = TEXT;
    ctx.font = '500 14px ' + MONO;
    ctx.fillText(c.id, cx + 24, ry + 22);
    ctx.fillStyle = MUTED;
    ctx.font = '400 12px ' + SANS;
    ctx.fillText(c.sub, cx + 24, ry + 42);

    // 3 bars
    const bwNaive = (c.naive / maxMs) * barMaxW * rowP;
    const bwOpt   = (c.opt   / maxMs) * barMaxW * rowP;
    const bwWasm  = (c.wasm  / maxMs) * barMaxW * rowP;

    // Naive bar
    ctx.fillStyle = '#475066';
    roundRect(barX, ry + 4, Math.max(3, bwNaive), 14, 3);
    ctx.fill();
    ctx.fillStyle = MUTED;
    ctx.font = '400 12px ' + MONO;
    ctx.fillText(c.naive.toFixed(2) + ' ms', barX + bwNaive + 8, ry + 15);

    // Opt JS bar
    ctx.fillStyle = ACCENT;
    roundRect(barX, ry + 23, Math.max(3, bwOpt), 14, 3);
    ctx.fill();
    ctx.fillStyle = TEXT;
    ctx.font = '500 12px ' + MONO;
    ctx.fillText(c.opt.toFixed(3) + ' ms', barX + bwOpt + 8, ry + 34);

    // WASM bar
    ctx.fillStyle = GREEN;
    roundRect(barX, ry + 42, Math.max(3, bwWasm), 14, 3);
    ctx.fill();
    ctx.fillStyle = TEXT2;
    ctx.font = '400 12px ' + MONO;
    ctx.fillText(c.wasm.toFixed(3) + ' ms', barX + bwWasm + 8, ry + 53);

    // Right speedup readout
    ctx.textAlign = 'right';
    ctx.fillStyle = TEXT;
    ctx.font = '600 22px ' + MONO;
    ctx.fillText(c.speedup, cx + cw - 28, ry + 28);
    ctx.fillStyle = c.note.includes('faster') || c.note.includes('parity') ? GREEN : TEXT2;
    ctx.font = '400 12px ' + MONO;
    ctx.fillText(c.note, cx + cw - 28, ry + 48);
    ctx.textAlign = 'left';
  }

  ctx.restore();
}

// Scene 3 (7.6 -> 11.4s): 3 Real-World High-Download Pure-JS OSS Libraries
function drawScene3(t, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;

  const lt = t - 7.6;
  const headerP = easeOut(seg(lt, 0.0, 0.6));

  ctx.fillStyle = ACCENT;
  ctx.font = '500 13px ' + MONO;
  ctx.fillText('02 / Real-world OSS libraries (~460M combined weekly npm downloads)', 56, 102 + (1 - headerP) * 10);

  ctx.fillStyle = TEXT;
  ctx.font = '500 32px ' + SANS;
  ctx.fillText('Benchmark case studies on JS parsers where WASM FFI does not fit', 56, 144 + (1 - headerP) * 12);

  const libs = [
    {
      name: 'eemeli/yaml',
      dl: '316M / week',
      tests: '3,413 tests · 0 lint errors',
      peak: '2.92×',
      rows: [
        ['openapi-stringify', '4.26 -> 1.46 ms', '2.92×', 2.92],
        ['k8s-parseAll',      '2.75 -> 1.68 ms', '1.64×', 1.64],
        ['lockfile-parse',    '6.25 -> 3.90 ms', '1.60×', 1.60],
        ['ci-workflow-parse', '0.98 -> 0.63 ms', '1.55×', 1.55],
        ['openapi-parse',     '3.83 -> 2.55 ms', '1.50×', 1.50],
      ],
      fixes: ['0 dictionary-mode CST nodes (was 160)', 'O(N²) -> O(1) duplicate key check', 'Skip wasted full-AST visit() on stringify'],
    },
    {
      name: 'fast-xml-parser',
      dl: '104M / week',
      tests: '343 specs · 97MB XML',
      peak: '2.81×',
      rows: [
        ['rss-parse-cdata',     '3.27 -> 1.16 ms', '2.81×', 2.81],
        ['soap-parse-ns',       '5.63 -> 2.01 ms', '2.81×', 2.81],
        ['catalog-parse-attrs', '7.09 -> 2.79 ms', '2.54×', 2.54],
        ['xml-validate',        '2.97 -> 1.33 ms', '2.23×', 2.23],
      ],
      fixes: ['Gate Matcher when no custom hooks', 'Bulk indexOf("<") + zero-regex attrs', 'Reuse EntityDecoder across parse()'],
    },
    {
      name: 'markdown-it',
      dl: '39.7M / week',
      tests: '654 CM + 343 specs',
      peak: '1.92×',
      rows: [
        ['gfm-tables',          '10.88 -> 5.67 ms', '1.92×', 1.92],
        ['tech-docs',           '3.60 -> 2.13 ms',  '1.69×', 1.69],
        ['commonmark-html-refs','0.97 -> 0.62 ms',  '1.57×', 1.57],
        ['blog-typogr-linkify', '4.26 -> 2.80 ms',  '1.52×', 1.52],
        ['chat-llm',            '2.95 -> 1.98 ms',  '1.49×', 1.49],
      ],
      fixes: ['Eliminate _defineProperty in StateInline', '128-entry ASCII inline rule dispatch', 'ASCII fast path in normalizeLink & escape'],
    },
  ];

  const cardW = 372, cardH = 490, gap = 26;
  for (let i = 0; i < libs.length; i++) {
    const lib = libs[i];
    const cp = easeOut(seg(lt, 0.25 + i * 0.18, 1.05 + i * 0.18));
    const x = 56 + i * (cardW + gap);
    const y = 178 + (1 - cp) * 20;

    ctx.save();
    ctx.globalAlpha = alpha * cp;

    roundRect(x, y, cardW, cardH, 10);
    ctx.fillStyle = CARD;
    ctx.fill();
    ctx.strokeStyle = BORDER_STRONG;
    ctx.stroke();

    // Top band
    ctx.fillStyle = TEXT;
    ctx.font = '500 20px ' + MONO;
    ctx.fillText(lib.name, x + 22, y + 38);

    ctx.textAlign = 'right';
    ctx.fillStyle = GREEN;
    ctx.font = '600 24px ' + MONO;
    ctx.fillText(lib.peak, x + cardW - 22, y + 40);
    ctx.textAlign = 'left';

    ctx.fillStyle = MUTED;
    ctx.font = '400 12px ' + MONO;
    ctx.fillText(lib.dl + '  ·  ' + lib.tests, x + 22, y + 62);

    ctx.fillStyle = BORDER;
    ctx.fillRect(x + 22, y + 78, cardW - 44, 1);

    // Workload rows with mini speedup bars
    const barP = easeOut(seg(lt, 0.6 + i * 0.18, 1.8 + i * 0.18));
    for (let r = 0; r < lib.rows.length; r++) {
      const [id, times, spd, val] = lib.rows[r];
      const ry = y + 106 + r * 50;

      ctx.fillStyle = TEXT;
      ctx.font = '400 13px ' + MONO;
      ctx.fillText(id, x + 22, ry);

      ctx.textAlign = 'right';
      ctx.fillStyle = ACCENT;
      ctx.font = '500 13px ' + MONO;
      ctx.fillText(spd, x + cardW - 22, ry);
      ctx.textAlign = 'left';

      ctx.fillStyle = MUTED;
      ctx.font = '400 11px ' + MONO;
      ctx.fillText(times, x + 22, ry + 17);

      // Bar track + fill
      const bx = x + 22, by = ry + 24, bw = cardW - 44;
      ctx.fillStyle = RAISED;
      roundRect(bx, by, bw, 5, 2.5);
      ctx.fill();
      ctx.fillStyle = ACCENT;
      roundRect(bx, by, bw * clamp((val / 3.0) * barP), 5, 2.5);
      ctx.fill();
    }

    // Bottom fixes list
    ctx.fillStyle = BORDER;
    ctx.fillRect(x + 22, y + 368, cardW - 44, 1);
    ctx.fillStyle = TEXT2;
    ctx.font = '500 11px ' + MONO;
    ctx.fillText('Key V8 fixes', x + 22, y + 390);
    ctx.font = '400 12px ' + SANS;
    ctx.fillStyle = MUTED;
    for (let f = 0; f < lib.fixes.length; f++) {
      ctx.fillText('· ' + lib.fixes[f], x + 22, y + 414 + f * 22);
    }

    ctx.restore();
  }

  ctx.restore();
}

// Scene 4 (11.4 -> 14.0s): Outro / Install CTA
function drawScene4(t, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;

  const lt = t - 11.4;
  const p = easeOut(seg(lt, 0.0, 0.8));

  ctx.textAlign = 'center';
  ctx.fillStyle = ACCENT;
  ctx.font = '500 14px ' + MONO;
  ctx.fillText('Open-source agent skill · MIT License', W / 2, 232 + (1 - p) * 14);

  ctx.fillStyle = TEXT;
  ctx.font = '500 48px ' + SANS;
  ctx.fillText('js-v8-turbo-skill', W / 2, 294 + (1 - p) * 18);

  ctx.fillStyle = TEXT2;
  ctx.font = '400 18px ' + SANS;
  ctx.fillText('Works with Codex, Claude Code, Cursor, and OpenCode', W / 2, 338 + (1 - p) * 14);

  // Command card
  const cw = 540, ch = 56, cx = (W - cw) / 2, cy = 382;
  roundRect(cx, cy, cw, ch, 10);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.font = '500 18px ' + MONO;
  ctx.fillStyle = TEXT;
  ctx.fillText('$ npx skills add deepkolos/js-v8-turbo-skill', W / 2, cy + 35);

  ctx.fillStyle = MUTED;
  ctx.font = '400 14px ' + MONO;
  ctx.fillText('github.com/deepkolos/js-v8-turbo-skill', W / 2, 488);
  ctx.textAlign = 'left';

  ctx.restore();
}

window.renderAt = function (t) {
  drawGrid();

  let stepLabel = '00 / Diagnosis';
  if (t >= 3.2 && t < 7.6) stepLabel = '01 / Mobile WebView vs Rust WASM';
  else if (t >= 7.6 && t < 11.4) stepLabel = '02 / Real-World OSS Case Studies';
  else if (t >= 11.4) stepLabel = '03 / Install';
  drawTopBar(t, stepLabel);

  const fade = 0.35;
  // Scene 1: 0 -> 3.2
  if (t < 3.2 + fade) {
    const a = t < 3.2 ? 1 : 1 - seg(t, 3.2, 3.2 + fade);
    drawScene1(t, a);
  }
  // Scene 2: 3.2 -> 7.6
  if (t >= 3.2 && t < 7.6 + fade) {
    const aIn = seg(t, 3.2, 3.2 + fade);
    const aOut = t < 7.6 ? 1 : 1 - seg(t, 7.6, 7.6 + fade);
    drawScene2(t, Math.min(aIn, aOut));
  }
  // Scene 3: 7.6 -> 11.4
  if (t >= 7.6 && t < 11.4 + fade) {
    const aIn = seg(t, 7.6, 7.6 + fade);
    const aOut = t < 11.4 ? 1 : 1 - seg(t, 11.4, 11.4 + fade);
    drawScene3(t, Math.min(aIn, aOut));
  }
  // Scene 4: 11.4 -> 14.0
  if (t >= 11.4) {
    const aIn = seg(t, 11.4, 11.4 + fade);
    drawScene4(t, aIn);
  }
};

window.renderAt(0);
</script>
</body>
</html>`;

// Serve the stage HTML locally
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(STAGE_HTML);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const stageUrl = `http://127.0.0.1:${port}/`;

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v8-intro-chrome-'));
const cdpPort = 9229;
const chrome = spawn(CHROME_PATH, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${userDataDir}`,
  `--window-size=${WIDTH},${HEIGHT}`,
  '--hide-scrollbars',
  stageUrl,
], { stdio: 'ignore' });

async function waitForWsUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const resp = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const list = await resp.json();
      const page = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for Chrome CDP');
}

const wsUrl = await waitForWsUrl();
const ws = new WebSocket(wsUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let msgId = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  }
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: WIDTH,
  height: HEIGHT,
  deviceScaleFactor: 1,
  mobile: false,
});
await send('Page.navigate', { url: stageUrl });
await new Promise((r) => setTimeout(r, 400));
const chk = await send('Runtime.evaluate', { expression: 'typeof window.renderAt', returnByValue: true });
if (chk.result?.value !== 'function') {
  throw new Error('Stage script failed to load: typeof renderAt = ' + JSON.stringify(chk));
}

// Stream PNG frames directly into ffmpeg (no huge temp folder needed!)
const mp4Path = path.join(outDir, 'intro.mp4');
const webmPath = path.join(outDir, 'intro.webm');
const posterPath = path.join(outDir, 'intro-poster.png');

const ff = spawn('ffmpeg', [
  '-y',
  '-f', 'image2pipe',
  '-vcodec', 'png',
  '-r', String(FPS),
  '-i', '-',
  '-c:v', 'libx264',
  '-pix_fmt', 'yuv420p',
  '-preset', 'slow',
  '-crf', '18',
  '-movflags', '+faststart',
  mp4Path,
], { stdio: ['pipe', 'ignore', 'pipe'] });

let ffErr = '';
ff.stderr.on('data', (d) => { ffErr += d.toString(); });

console.log(`Rendering ${TOTAL_FRAMES} frames (${DURATION_S}s @ ${FPS}fps, ${WIDTH}x${HEIGHT})...`);
const posterFrame = Math.round(5.6 * FPS); // crisp Mobile WebView chart frame
const previewFrames = new Map([
  [Math.round(2.4 * FPS), '/tmp/v8-intro-scene1.png'],
  [Math.round(5.6 * FPS), '/tmp/v8-intro-scene2.png'],
  [Math.round(9.8 * FPS), '/tmp/v8-intro-scene3.png'],
  [Math.round(12.8 * FPS), '/tmp/v8-intro-scene4.png'],
]);

for (let f = 0; f < TOTAL_FRAMES; f++) {
  const t = f / FPS;
  const ev = await send('Runtime.evaluate', { expression: `window.renderAt(${t.toFixed(4)})` });
  if (ev.exceptionDetails) throw new Error('renderAt error: ' + JSON.stringify(ev.exceptionDetails));
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(data, 'base64');
  if (f === posterFrame) {
    fs.writeFileSync(posterPath, buf);
  }
  if (previewFrames.has(f)) {
    fs.writeFileSync(previewFrames.get(f), buf);
  }
  if (!ff.stdin.write(buf)) {
    await new Promise((r) => ff.stdin.once('drain', r));
  }
  if ((f + 1) % 60 === 0 || f === TOTAL_FRAMES - 1) {
    process.stdout.write(`  frame ${f + 1}/${TOTAL_FRAMES}\n`);
  }
}

ff.stdin.end();
const ffCode = await new Promise((r) => ff.on('close', r));
ws.close();
chrome.kill('SIGTERM');
server.close();

if (ffCode !== 0) {
  console.error('ffmpeg mp4 failed:', ffErr);
  process.exit(1);
}

// Also encode a compact WebM (VP9) for fallback
const wm = spawnSync('ffmpeg', [
  '-y', '-i', mp4Path,
  '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-deadline', 'good', '-cpu-used', '2',
  '-an', webmPath,
], { stdio: 'pipe' });

console.log('Generated:');
for (const fp of [mp4Path, webmPath, posterPath]) {
  if (fs.existsSync(fp)) {
    console.log(`  ${path.relative(repoRoot, fp)} (${(fs.statSync(fp).size / 1024).toFixed(1)} KB)`);
  }
}
if (wm.status !== 0) {
  console.warn('WebM encode skipped/failed:', wm.stderr?.toString().slice(-200));
}
