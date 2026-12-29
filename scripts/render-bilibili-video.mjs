#!/usr/bin/env node
/**
 * Bilibili 1080p Chinese Narrated Intro Video Generator for `js-v8-turbo-skill`
 *
 * Pipeline:
 *   1. Synthesize crisp Chinese voiceover per scene with `edge-tts` (zh-CN-YunyangNeural)
 *   2. Probe exact per-scene audio durations with `ffprobe` to build a zero-drift timeline
 *   3. Render 1920x1080 @ 30fps synchronized Chinese visual slides + bottom subtitles via Headless Chrome CDP
 *   4. Mux H.264 video + AAC 192kbps audio (with burned-in Chinese subtitles) into Bilibili-ready MP4 + cover PNG
 *
 * Usage:
 *   node scripts/render-bilibili-video.mjs [--voice=zh-CN-YunyangNeural] [--rate=+8%]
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

const argv = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    return m ? [m[1], m[2] ?? '1'] : [a, '1'];
  })
);

const VOICE = argv.voice || 'zh-CN-YunyangNeural';
const RATE = argv.rate || '+16%';
const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 30;

const CHROME_PATH = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
].find((p) => fs.existsSync(p));

if (!CHROME_PATH) {
  console.error('Could not find Chrome/Edge executable.');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// 7-scene Chinese Bilibili script (natural, punchy, engineering tone)
// Each scene has `lines` (subtitles synced proportionally by audio duration)
// ---------------------------------------------------------------------------
const SCENES = [
  {
    id: 'hook',
    tag: '01 / 问题引入',
    pauseAfter: 0.35,
    segments: [
      {
        tts: '准备把卡顿的 JS 热点重写成 Rust 或 WebAssembly 之前，先等等。',
        sub: '准备把卡顿的 JS 热点重写成 Rust / WASM 之前，先等等',
      },
      {
        tts: '很多 JS 代码逻辑没错、单测全绿，线上却慢一截，真正的原因往往是 V8 在后台悄悄触发了去优化。',
        sub: '逻辑正确、单测全绿却慢一截，根因往往是 V8 触发了 deopt 去优化',
      },
      {
        tts: '今天分享我开源的 Agent Skill：js-v8-turbo，让你的 AI 助手按固定流程自动定位并修掉这些 V8 性能坑。',
        sub: '开源 Agent Skill：js-v8-turbo，让 AI 助手自动定位并修复 V8 性能坑',
      },
    ],
  },
  {
    id: 'code-traps',
    tag: '02 / 逻辑没错却吃满 V8 惩罚',
    pauseAfter: 0.4,
    segments: [
      {
        tts: '先看三段最常见的代码，逻辑完全正确，却吃满了 V8 编译层惩罚。',
        sub: '三段逻辑完全正确、却吃满 V8 编译层惩罚的常见代码',
      },
      {
        tts: '第一，delete 临时属性加条件对象展开，会把对象打进词典模式，固定偏移量读取全部失效。',
        sub: '① delete + 条件展开 → 对象掉进 Dictionary Mode，固定偏移量加载失效',
      },
      {
        tts: '第二，共享循环混读 TypedArray 和浮点数组，会把几百个矩阵数组传染退化成装箱指针数组。',
        sub: '② 共享循环混合读 TypedArray 与 JS 数组 → Elements Kind 传染退化',
      },
      {
        tts: '第三，对象字面量键序不统一，超过四种隐藏类就掉进超态内联缓存，耗时直接暴涨十倍以上。',
        sub: '③ 超过 4 种隐藏类（Map）→ Megamorphic 超态 IC，耗时暴涨',
      },
    ],
  },
  {
    id: 'workflow',
    tag: '03 / 四步工作流与严格门禁',
    pauseAfter: 0.35,
    segments: [
      {
        tts: 'js-v8-turbo 把排查固化为四步：先跑内置 v8-audit 脚本，开原生诊断语法和详细去优化日志，抓出慢属性、数组退化和精确行列。',
        sub: 'Step 1：v8-audit.mjs 开启 natives 语法与 verbose deopt，直出热点与退化行列',
      },
      {
        tts: '接着对照 V8 官方博客反模式库，做最小侵入的单态和对象池重构。',
        sub: 'Step 2 & 3：对照 v8.dev 反模式库定位根因，做最小侵入的单态重构',
      },
      {
        tts: '最后走硬性门禁：关掉所有诊断开关，在纯净产物上跑 ABBA 平衡实测，同时校验逐字节等价和全量单测。',
        sub: 'Step 4 门禁：关闭诊断参数，在纯净产物上跑 ABBA 平衡实测 + 全量单测',
      },
    ],
  },
  {
    id: 'webview-bench',
    tag: '04 / 移动端真机 WebView 对比 Rust WASM',
    pauseAfter: 0.4,
    segments: [
      {
        tts: '我们在 Android 16 骁龙 8 Elite 物理真机的系统 WebView 上，拿五个 V8 经典陷阱，和 Rust 编译的 WASM 做了同算法正面对比。',
        sub: 'Android 16 骁龙 8 Elite 真机系统 WebView：5 个 v8.dev 陷阱对比 Rust WASM',
      },
      {
        tts: '纯 JS 修掉退化后，吞吐提升了百分之一百八十二到百分之两千七百一十六。',
        sub: '纯 JS 修掉 V8 退化后，实测吞吐提升 +182% ~ +2716%',
      },
      {
        tts: '其中三项直接追平甚至小幅快于 Rust WASM，而且零跨边界序列化成本。',
        sub: '5 项中 3 项追平甚至反超 Rust WASM（+12% ~ +13%），且零 FFI 成本',
      },
    ],
  },
  {
    id: 'oss-cases',
    tag: '05 / 三个纯 JS 开源库实战评测',
    pauseAfter: 0.4,
    segments: [
      {
        tts: '再看 YAML、XML、Markdown 这类直接输出深层 JS 对象树和插件回调的开源库，它们极难用 WASM 改造。',
        sub: 'YAML / XML / Markdown 解析器输出深层 JS 对象图与插件回调，极难 WASM 化',
      },
      {
        tts: '我们用这个 Skill 做了本地可复现补丁评测，全部通过上游全量单测。',
        sub: '本地可复现补丁评测，100% 通过上游全量单测、类型检查与 lint',
      },
      {
        tts: 'yaml 序列化最高提速百分之一百九十二；fast-xml-parser 提速百分之一百二十三到一百八十一；markdown-it 消除五十七处转译 defineProperty 并加上字符码分发表，表格场景提速百分之九十二。',
        sub: 'yaml +50%~+192% · fast-xml-parser +123%~+181% · markdown-it +49%~+92%',
      },
    ],
  },
  {
    id: 'outro',
    tag: '06 / 一行安装与开源地址',
    pauseAfter: 0.7,
    segments: [
      {
        tts: '项目 MIT 开源，兼容 Codex、Claude Code、Cursor 和 OpenCode，一行 npx skills add 直接安装。',
        sub: 'MIT 开源，支持 Codex / Claude Code / Cursor / OpenCode，一行命令安装',
      },
      {
        tts: '基准脚本、Rust 源码和开源库补丁全在仓库里可一键复现，链接在简介和置顶评论，欢迎试用和三连！',
        sub: '全部基准与补丁均可本地复现，链接见简介，欢迎试用与一键三连！',
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// Step 1: Synthesize per-segment TTS MP3 via edge-tts and probe exact duration
// ---------------------------------------------------------------------------
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v8-bili-'));
console.log(`Work dir: ${workDir}`);
console.log(`Synthesizing Chinese voiceover (${VOICE}, rate=${RATE})...`);

function probeDuration(filePath) {
  const res = spawnSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    filePath,
  ], { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`ffprobe failed: ${res.stderr}`);
  return parseFloat(res.stdout.trim());
}

const timeline = [];
const audioConcatEntries = [];
let cursor = 0.25; // slight 0.25s lead-in before voice starts

// Lead-in silence
const leadSilence = path.join(workDir, 'sil-lead.wav');
spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '0.25', leadSilence], { stdio: 'ignore' });
audioConcatEntries.push(leadSilence);

let segCounter = 0;

for (const scene of SCENES) {
  const sceneStart = cursor;
  const subTimeline = [];

  for (let sIdx = 0; sIdx < scene.segments.length; sIdx++) {
    const seg = scene.segments[sIdx];
    const mp3File = path.join(workDir, `seg-${String(segCounter).padStart(2, '0')}.mp3`);
    const wavFile = path.join(workDir, `seg-${String(segCounter).padStart(2, '0')}.wav`);

    const ttsRes = spawnSync('edge-tts', [
      '--voice', VOICE,
      '--rate', RATE,
      '--text', seg.tts,
      '--write-media', mp3File,
    ], { encoding: 'utf8' });
    if (ttsRes.status !== 0) {
      throw new Error(`edge-tts failed on segment ${segCounter}: ${ttsRes.stderr}`);
    }

    // Trim leading/trailing dead silence lightly & convert to uniform 48kHz mono WAV
    spawnSync('ffmpeg', [
      '-y', '-i', mp3File,
      '-af', 'silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.08:start_threshold=-45dB,areverse',
      '-ar', '48000', '-ac', '1',
      wavFile,
    ], { stdio: 'ignore' });

    const dur = probeDuration(wavFile);
    const segStart = cursor;
    const segEnd = cursor + dur;

    subTimeline.push({ start: segStart, end: segEnd, sub: seg.sub });
    audioConcatEntries.push(wavFile);
    cursor = segEnd;

    // Small 0.16s breath pause between segments inside the same scene
    if (sIdx < scene.segments.length - 1) {
      const gapWav = path.join(workDir, `gap-${segCounter}.wav`);
      spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '0.16', gapWav], { stdio: 'ignore' });
      audioConcatEntries.push(gapWav);
      cursor += 0.16;
    }

    segCounter++;
  }

  // Scene-end pause
  const pauseWav = path.join(workDir, `pause-${scene.id}.wav`);
  spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', String(scene.pauseAfter), pauseWav], { stdio: 'ignore' });
  audioConcatEntries.push(pauseWav);
  cursor += scene.pauseAfter;

  timeline.push({
    id: scene.id,
    tag: scene.tag,
    start: sceneStart,
    end: cursor,
    subs: subTimeline,
  });
  console.log(`  [${scene.id.padEnd(14)}] ${sceneStart.toFixed(2)}s -> ${cursor.toFixed(2)}s (${(cursor - sceneStart).toFixed(2)}s)`);
}

// Concatenate all WAV chunks into one master narration track + gentle loudness normalization
const concatListPath = path.join(workDir, 'concat.txt');
fs.writeFileSync(concatListPath, audioConcatEntries.map((f) => `file '${f}'`).join('\n'), 'utf8');
const masterAudio = path.join(workDir, 'narration.m4a');
const concatRes = spawnSync('ffmpeg', [
  '-y', '-f', 'concat', '-safe', '0', '-i', concatListPath,
  '-af', 'loudnorm=I=-16:TP=-1.5:LRA=9',
  '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
  masterAudio,
], { encoding: 'utf8' });
if (concatRes.status !== 0) {
  throw new Error(`ffmpeg audio concat failed: ${concatRes.stderr}`);
}

const totalDuration = probeDuration(masterAudio);
const totalFrames = Math.ceil(totalDuration * FPS);
console.log(`Total narration duration: ${totalDuration.toFixed(2)}s (${totalFrames} frames @ ${FPS}fps)`);


// ---------------------------------------------------------------------------
// Step 2: Build 1920x1080 Chinese Canvas Stage HTML synced to `timeline`
// ---------------------------------------------------------------------------
const TIMELINE_JSON = JSON.stringify(timeline);

const STAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${WIDTH}px;
    height: ${HEIGHT}px;
    overflow: hidden;
    background: #0b0d14;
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
const TOTAL_DUR = ${totalDuration.toFixed(4)};
const TIMELINE = ${TIMELINE_JSON};

const BG = '#0b0d14';
const DEEP = '#07080d';
const CARD = '#11141c';
const RAISED = '#1a1e28';
const BORDER = 'rgba(238,240,245,0.09)';
const BORDER_STRONG = 'rgba(238,240,245,0.17)';
const TEXT = '#eef0f5';
const TEXT2 = '#a3a9b8';
const MUTED = '#7a8296';
const ACCENT = '#3b82f6';
const GREEN = '#4cc38a';
const RED = '#e5484d';
const AMBER = '#e3b341';

const SANS = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, sans-serif';
const MONO = '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace';

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a, b, t) => a + (b - a) * t;
const easeOut = (t) => 1 - Math.pow(1 - clamp(t), 3);
const seg = (t, t0, t1) => clamp((t - t0) / Math.max(0.001, t1 - t0));

function rr(x, y, w, h, r) {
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

function drawBackdrop() {
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(238,240,245,0.032)';
  ctx.lineWidth = 1;
  for (let x = 80; x < W; x += 80) {
    ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke();
  }
  for (let y = 80; y < H; y += 80) {
    ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke();
  }
}

function drawTopBar(t, tag) {
  ctx.fillStyle = DEEP;
  ctx.fillRect(0, 0, W, 68);
  ctx.fillStyle = BORDER;
  ctx.fillRect(0, 67, W, 1);

  ctx.fillStyle = ACCENT;
  rr(64, 21, 28, 28, 6);
  ctx.fill();
  ctx.fillStyle = '#07080d';
  ctx.font = '700 16px ' + MONO;
  ctx.fillText('V8', 68, 41);

  ctx.fillStyle = TEXT;
  ctx.font = '600 20px ' + MONO;
  ctx.fillText('js-v8-turbo', 106, 42);

  ctx.fillStyle = MUTED;
  ctx.font = '400 17px ' + MONO;
  ctx.fillText('github.com/deepkolos/js-v8-turbo-skill', 268, 42);

  ctx.textAlign = 'right';
  ctx.fillStyle = TEXT2;
  ctx.font = '500 17px ' + SANS;
  ctx.fillText(tag, W - 64, 42);
  ctx.textAlign = 'left';

  ctx.fillStyle = ACCENT;
  ctx.fillRect(0, 65, W * clamp(t / TOTAL_DUR), 3);
}

function drawSubtitle(t) {
  let activeSub = '';
  for (const sc of TIMELINE) {
    for (const sb of sc.subs) {
      if (t >= sb.start - 0.05 && t <= sb.end + 0.08) {
        activeSub = sb.sub;
        break;
      }
    }
    if (activeSub) break;
  }
  if (!activeSub) return;

  ctx.save();
  ctx.font = '500 30px ' + SANS;
  const tw = ctx.measureText(activeSub).width;
  const padX = 28, boxH = 58;
  const boxW = Math.min(W - 120, tw + padX * 2);
  const bx = (W - boxW) / 2;
  const by = H - 86;

  rr(bx, by, boxW, boxH, 10);
  ctx.fillStyle = 'rgba(7, 8, 13, 0.88)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(238, 240, 245, 0.14)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#f5f7fb';
  ctx.fillText(activeSub, W / 2, by + 39);
  ctx.restore();
}

// Scene 1: Hook & Problem + Diagnostic Terminal
function drawHook(lt, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  const p1 = easeOut(seg(lt, 0.0, 0.8));
  const p2 = easeOut(seg(lt, 0.6, 1.5));
  const p3 = easeOut(seg(lt, 1.5, 4.5));

  const lx = 84;
  ctx.fillStyle = ACCENT;
  ctx.font = '500 18px ' + MONO;
  ctx.fillText('OPEN-SOURCE AGENT SKILL · V8 JIT PERFORMANCE', lx, 196 + (1 - p1) * 16);

  ctx.fillStyle = TEXT;
  ctx.font = '600 66px ' + SANS;
  ctx.fillText('重写 Rust / WASM 前，', lx, 286 + (1 - p1) * 20);
  ctx.fillText('先修掉 V8 deopt。', lx, 368 + (1 - p1) * 20);

  ctx.globalAlpha = alpha * p2;
  ctx.fillStyle = TEXT2;
  ctx.font = '400 24px ' + SANS;
  ctx.fillText('面向 Codex / Claude Code / Cursor / OpenCode 的 V8 性能审计 Skill', lx, 434);
  ctx.fillText('自动排查隐藏类分裂、数组类型退化、超态 IC 与转译开销', lx, 472);

  // Install pill
  rr(lx, 524, 670, 62, 10);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.strokeStyle = BORDER_STRONG;
  ctx.stroke();
  ctx.fillStyle = MUTED;
  ctx.font = '500 21px ' + MONO;
  ctx.fillText('$', lx + 22, 563);
  ctx.fillStyle = TEXT;
  ctx.fillText('npx skills add deepkolos/js-v8-turbo-skill', lx + 48, 563);

  // 3 highlight cards
  const stats = [
    ['+182% ~ +2716%', '移动端 WebView 实测提升'],
    ['+49% ~ +192%', '三个纯 JS 开源库评测'],
    ['100% 全绿', '上游单测与逐字节一致'],
  ];
  for (let i = 0; i < stats.length; i++) {
    const sx = lx + i * 260;
    ctx.fillStyle = GREEN;
    ctx.font = '600 26px ' + MONO;
    ctx.fillText(stats[i][0], sx, 680);
    ctx.fillStyle = MUTED;
    ctx.font = '400 17px ' + SANS;
    ctx.fillText(stats[i][1], sx, 712);
  }

  // Right terminal
  const tx = 910, ty = 152, tw = 926, th = 720;
  rr(tx, ty, tw, th, 14);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.strokeStyle = BORDER_STRONG;
  ctx.stroke();

  ctx.fillStyle = RAISED;
  rr(tx, ty, tw, 50, 14);
  ctx.fill();
  ctx.fillRect(tx, ty + 34, tw, 16);
  ctx.fillStyle = BORDER;
  ctx.fillRect(tx, ty + 50, tw, 1);

  ctx.fillStyle = MUTED;
  ctx.font = '400 16px ' + MONO;
  ctx.fillText('v8-audit.mjs  —  --allow-natives-syntax  --trace-deopt-verbose', tx + 24, ty + 31);

  const lines = [
    { text: '$ node skills/js-v8-turbo/scripts/v8-audit.mjs \\\\', color: TEXT },
    { text: '    --node-entry=./workload.mjs --top=6', color: TEXT2 },
    { text: '', color: TEXT },
    { text: 'V8 内部状态 (--allow-natives-syntax):', color: ACCENT },
    { text: '  %HasFastProperties(cstItem)     -> false  [Dictionary Mode]', color: RED },
    { text: '  %HasObjectElements(mat4.el)     -> true   [DBL_P -> OBJ_P]', color: RED },
    { text: '  %HaveSameMap(entity[0], [1])    -> false  [8 Maps: Megamorphic]', color: RED },
    { text: '', color: TEXT },
    { text: '去优化热点 (--trace-deopt-verbose):', color: ACCENT },
    { text: '  23x  lex       [TURBOFAN deopt-eager: generic named access]', color: AMBER },
    { text: '  22x  parse     [TURBOFAN deopt-eager: generic named access]', color: AMBER },
    { text: '  19x  parseXml  [TURBOFAN deopt-eager: wrong map]', color: AMBER },
    { text: '', color: TEXT },
    { text: 'Skill 优化后（关闭诊断参数 · 纯净 ABBA 实测）:', color: GREEN },
    { text: '  词典模式对象 (SlowProperties)     160   ->  0', color: GREEN },
    { text: '  热循环 TurboFan eager deopt       45x   ->  0x', color: GREEN },
    { text: '  逐字节输出等价 & 上游全量单测      PASS', color: GREEN },
  ];
  const visible = Math.floor(lerp(2, lines.length + 0.9, p3));
  ctx.font = '400 18.5px ' + MONO;
  for (let i = 0; i < Math.min(lines.length, visible); i++) {
    ctx.fillStyle = lines[i].color;
    ctx.fillText(lines[i].text, tx + 28, ty + 96 + i * 35);
  }
  ctx.restore();
}

// Scene 2: 3 Concrete "Correct Logic, V8 Penalty" Code Cards
function drawCodeTraps(lt, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  const hp = easeOut(seg(lt, 0, 0.7));

  ctx.fillStyle = ACCENT;
  ctx.font = '500 18px ' + MONO;
  ctx.fillText('02 / 代码 Review 看不出 Bug，但 V8 悄悄掉进慢路径', 84, 134 + (1 - hp) * 12);
  ctx.fillStyle = TEXT;
  ctx.font = '600 44px ' + SANS;
  ctx.fillText('三段逻辑完全正确、却吃满 V8 惩罚的常见写法', 84, 192 + (1 - hp) * 12);

  const cards = [
    {
      num: '陷阱 01',
      title: 'delete + 条件展开',
      badLabel: 'Dictionary Mode（词典模式）',
      badCode: [
        'const rec = {',
        '  meshId, matId,',
        '  ...(side >= 0 ? { side } : {}),',
        '  tmpFlag: i,',
        '};',
        'delete rec.tmpFlag; // 变慢属性!',
      ],
      goodCode: [
        'class DrawItem {',
        '  constructor(meshId, matId, side) {',
        '    this.meshId = meshId;',
        '    this.matId = matId;',
        '    this.side = side; // 无值用 -1',
        '  }',
        '}',
      ],
      gain: '+2716%',
      note: '15.71 ms -> 0.56 ms（移动端）',
      appearAt: 2.2,
    },
    {
      num: '陷阱 02',
      title: '混合数组共享循环',
      badLabel: 'Elements Kind 传染退化',
      badCode: [
        'function copy(dst, src, len) {',
        '  // 同一个循环既读 Float32Array',
        '  // 又读普通数组与 Matrix4.elements',
        '  for (let i = 0; i < len; i++)',
        '    dst[i] = src[i]; // DBL -> OBJ!',
        '}',
      ],
      goodCode: [
        'function copyTyped(dst, f32, len) {',
        '  for (let i = 0; i < len; i++)',
        '    dst[i] = f32[i];',
        '}',
        'function copyMat4(dst, a) {',
        '  dst[0]=a[0]; /* ...展开至 a[15] */',
        '}',
      ],
      gain: '+616%',
      note: '8.42 ms -> 1.18 ms（移动端）',
      appearAt: 6.5,
    },
    {
      num: '陷阱 03',
      title: '字面量键顺序分裂',
      badLabel: '超过 4-Map → Megamorphic',
      badCode: [
        '// JS 语义等价，但在 V8 里是不同 Map',
        'const a = { x, y, vx, vy, mass };',
        'const b = { y, x, vx, vy, mass, tag };',
        'const c = { vx, vy, x, y, mass, ok };',
        '// 超过 4 种 Map → 循环属性全退化',
        'vx = e.vx * e.drag + 0.01 / e.mass;',
      ],
      goodCode: [
        'class Particle {',
        '  constructor(x,y,vx,vy,mass,drag) {',
        '    this.x = x; this.y = y;',
        '    this.vx = vx; this.vy = vy;',
        '    this.mass = mass; this.drag = drag;',
        '  } // %HaveSameMap === true',
        '}',
      ],
      gain: '+2004%',
      note: '16.37 ms -> 0.78 ms（移动端）',
      appearAt: 11.0,
    },
  ];

  const cw = 556, ch = 716, gap = 42;
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    const cp = easeOut(seg(lt, Math.min(c.appearAt, 0.4 + i * 2.8), Math.min(c.appearAt + 0.8, 1.2 + i * 2.8)));
    const x = 84 + i * (cw + gap);
    const y = 232 + (1 - cp) * 24;

    ctx.save();
    ctx.globalAlpha = alpha * Math.max(0.22, cp);

    rr(x, y, cw, ch, 14);
    ctx.fillStyle = CARD;
    ctx.fill();
    ctx.strokeStyle = cp > 0.9 ? BORDER_STRONG : BORDER;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Header
    ctx.fillStyle = ACCENT;
    ctx.font = '600 15px ' + MONO;
    ctx.fillText(c.num, x + 28, y + 40);

    ctx.textAlign = 'right';
    ctx.fillStyle = GREEN;
    ctx.font = '700 30px ' + MONO;
    ctx.fillText(c.gain, x + cw - 28, y + 48);
    ctx.textAlign = 'left';

    ctx.fillStyle = TEXT;
    ctx.font = '600 26px ' + SANS;
    ctx.fillText(c.title, x + 28, y + 78);

    // Bad badge + code box
    rr(x + 28, y + 102, cw - 56, 34, 6);
    ctx.fillStyle = 'rgba(229, 72, 77, 0.14)';
    ctx.fill();
    ctx.fillStyle = RED;
    ctx.font = '500 16px ' + SANS;
    ctx.fillText('✕  ' + c.badLabel, x + 42, y + 125);

    rr(x + 28, y + 148, cw - 56, 212, 10);
    ctx.fillStyle = DEEP;
    ctx.fill();
    ctx.strokeStyle = 'rgba(229, 72, 77, 0.25)';
    ctx.stroke();
    ctx.font = '400 16px ' + MONO;
    for (let k = 0; k < c.badCode.length; k++) {
      ctx.fillStyle = c.badCode[k].includes('//') ? '#e3b341' : '#d6dae6';
      ctx.fillText(c.badCode[k], x + 44, y + 182 + k * 28);
    }

    // Good badge + code box
    rr(x + 28, y + 382, cw - 56, 34, 6);
    ctx.fillStyle = 'rgba(76, 195, 138, 0.14)';
    ctx.fill();
    ctx.fillStyle = GREEN;
    ctx.font = '500 16px ' + SANS;
    ctx.fillText('✓  单态 / 固定形状重构', x + 42, y + 405);

    rr(x + 28, y + 428, cw - 56, 224, 10);
    ctx.fillStyle = DEEP;
    ctx.fill();
    ctx.strokeStyle = 'rgba(76, 195, 138, 0.28)';
    ctx.stroke();
    ctx.font = '400 16px ' + MONO;
    for (let k = 0; k < c.goodCode.length; k++) {
      ctx.fillStyle = c.goodCode[k].includes('//') || c.goodCode[k].includes('/*') ? GREEN : '#d6dae6';
      ctx.fillText(c.goodCode[k], x + 44, y + 462 + k * 28);
    }

    ctx.fillStyle = TEXT2;
    ctx.font = '500 16px ' + MONO;
    ctx.fillText(c.note, x + 28, y + 688);

    ctx.restore();
  }
  ctx.restore();
}

// Scene 3: 4-Step Workflow + Strict Clean ABBA Guardrail
function drawWorkflow(lt, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  const hp = easeOut(seg(lt, 0, 0.7));

  ctx.fillStyle = ACCENT;
  ctx.font = '500 18px ' + MONO;
  ctx.fillText('03 / js-v8-turbo 自动化四步工作流', 84, 136 + (1 - hp) * 12);
  ctx.fillStyle = TEXT;
  ctx.font = '600 44px ' + SANS;
  ctx.fillText('不再靠猜做优化：诊断、匹配、重构、纯净验收', 84, 196 + (1 - hp) * 12);

  const steps = [
    {
      num: 'STEP 01',
      title: 'v8-audit.mjs 一键审计',
      color: ACCENT,
      bullets: [
        '支持 Node.js 与 Playwright CDP',
        '--allow-natives-syntax 检测 Map/数组',
        '--trace-deopt-verbose 定位行列',
        '50µs CPU Profiler 抓真实自耗时',
      ],
      t0: 0.3,
    },
    {
      num: 'STEP 02',
      title: '匹配 V8 反模式库',
      color: ACCENT,
      bullets: [
        'Elements Kind 退化与空洞数组',
        'null 初始化数值 / Slack Tracking',
        'ES2018 转译 _defineProperty',
        'JSON.stringify 快路径与 env 拦截',
      ],
      t0: 2.8,
    },
    {
      num: 'STEP 03',
      title: '二分隔离与单态重构',
      color: ACCENT,
      bullets: [
        '用 %HaveSameMap 二分污染点',
        '固定形状对象池替代 delete/spread',
        '静态属性分支替代动态 obj[key]',
        'SIMD indexOf + 128B 查表替代正则',
      ],
      t0: 5.0,
    },
    {
      num: 'STEP 04',
      title: '纯净 ABBA 严格门禁',
      color: GREEN,
      bullets: [
        '严禁带 natives 开关报最终成绩',
        'base → cand → cand → base 平衡轮换',
        '校验输出逐字节等价（Parity PASS）',
        '上游全量单测 + Lint + 类型检查',
      ],
      t0: 7.4,
    },
  ];

  const sw = 412, sh = 420, gap = 34;
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    const sp = easeOut(seg(lt, st.t0, st.t0 + 0.8));
    const x = 84 + i * (sw + gap);
    const y = 250 + (1 - sp) * 20;

    ctx.save();
    ctx.globalAlpha = alpha * Math.max(0.25, sp);
    rr(x, y, sw, sh, 14);
    ctx.fillStyle = CARD;
    ctx.fill();
    ctx.strokeStyle = i === 3 && sp > 0.8 ? GREEN : BORDER_STRONG;
    ctx.lineWidth = i === 3 && sp > 0.8 ? 2 : 1;
    ctx.stroke();

    ctx.fillStyle = st.color;
    ctx.font = '600 16px ' + MONO;
    ctx.fillText(st.num, x + 28, y + 48);

    ctx.fillStyle = TEXT;
    ctx.font = '600 26px ' + SANS;
    ctx.fillText(st.title, x + 28, y + 92);

    ctx.fillStyle = BORDER;
    ctx.fillRect(x + 28, y + 114, sw - 56, 1);

    ctx.font = '400 19px ' + SANS;
    ctx.fillStyle = TEXT2;
    for (let b = 0; b < st.bullets.length; b++) {
      ctx.fillText('·  ' + st.bullets[b], x + 28, y + 162 + b * 56);
    }

    // Arrow to next card
    if (i < 3) {
      ctx.fillStyle = MUTED;
      ctx.font = '600 24px ' + MONO;
      ctx.fillText('→', x + sw + 9, y + sh / 2);
    }
    ctx.restore();
  }

  // Bottom guardrail callout banner
  const gp = easeOut(seg(lt, 7.8, 8.8));
  ctx.save();
  ctx.globalAlpha = alpha * gp;
  rr(84, 718, W - 168, 130, 12);
  ctx.fillStyle = 'rgba(227, 179, 65, 0.10)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(227, 179, 65, 0.45)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = AMBER;
  ctx.font = '600 22px ' + SANS;
  ctx.fillText('⚠  写死在 SKILL.md 里的硬性测量门禁', 118, 766);
  ctx.fillStyle = TEXT;
  ctx.font = '400 21px ' + SANS;
  ctx.fillText('--allow-natives-syntax 与 --trace-deopt 仅用于诊断；最终收益只在纯净生产构建上用 ABBA 实测汇报。', 118, 810);
  ctx.restore();

  ctx.restore();
}

// Scene 4: Mobile Android WebView vs Rust WASM Chart
function drawWebViewBench(lt, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  const hp = easeOut(seg(lt, 0, 0.7));

  ctx.fillStyle = ACCENT;
  ctx.font = '500 18px ' + MONO;
  ctx.fillText('04 / Android 16 · 骁龙 8 Elite 物理真机 · 系统 WebView (Chrome 134, V8 13.4)', 84, 132 + (1 - hp) * 12);
  ctx.fillStyle = TEXT;
  ctx.font = '600 44px ' + SANS;
  ctx.fillText('5 项 v8.dev 经典陷阱：纯 JS 优化后 3 项追平/反超 Rust WASM', 84, 190 + (1 - hp) * 12);

  // Legend
  const legend = [
    { label: '未优化 JS（触发 V8 陷阱）', color: '#475066' },
    { label: 'Skill 优化版 JS', color: ACCENT },
    { label: 'Rust WASM (-O3 + wasm-opt)', color: GREEN },
  ];
  let lx = 84;
  ctx.font = '500 19px ' + SANS;
  for (const item of legend) {
    ctx.fillStyle = item.color;
    rr(lx, 218, 18, 18, 4);
    ctx.fill();
    ctx.fillStyle = TEXT2;
    ctx.fillText(item.label, lx + 28, 234);
    lx += ctx.measureText(item.label).width + 66;
  }

  const cx = 84, cy = 260, cw = W - 168, ch = 684;
  rr(cx, cy, cw, ch, 14);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.strokeStyle = BORDER_STRONG;
  ctx.stroke();

  const cases = [
    { id: 'dict-mode-draw-dispatch', sub: 'delete + 条件展开 → 固定形状对象池', naive: 15.713, opt: 0.558, wasm: 0.625, speedup: '+2716%', note: 'JS 快 +12%', win: true },
    { id: 'megamorphic-shape-ic',    sub: '8 种对象形状 → 单态 Class',         naive: 16.368, opt: 0.778, wasm: 0.880, speedup: '+2004%', note: 'JS 快 +13%', win: true },
    { id: 'int32-smi-hash',          sub: '闭包与浮点溢出 → Math.imul Int32',   naive: 17.935, opt: 2.360, wasm: 2.358, speedup: '+660%',  note: '0% 与 WASM 持平', win: true },
    { id: 'elements-kind-mat4',      sub: 'OBJ_P 传染退化 → Float64Array 展开',  naive: 8.418,  opt: 1.175, wasm: 0.823, speedup: '+616%',  note: '较 WASM -30%', win: false },
    { id: 'holey-vs-packed-array',   sub: 'HOLEY_ELEMENTS → PACKED_DOUBLE',     naive: 4.953,  opt: 1.755, wasm: 1.585, speedup: '+182%',  note: '较 WASM -10%', win: false },
  ];

  const maxMs = 19.0;
  const barX = cx + 430;
  const barMaxW = 920;
  const rowH = 124;

  ctx.font = '400 15px ' + MONO;
  for (const tick of [0, 5, 10, 15]) {
    const gx = barX + (tick / maxMs) * barMaxW;
    ctx.strokeStyle = 'rgba(238,240,245,0.06)';
    ctx.beginPath(); ctx.moveTo(gx, cy + 20); ctx.lineTo(gx, cy + ch - 42); ctx.stroke();
    ctx.fillStyle = MUTED;
    ctx.fillText(tick + ' ms', gx - 16, cy + ch - 16);
  }

  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const ry = cy + 36 + i * rowH;
    const rp = easeOut(seg(lt, 0.6 + i * 0.28, 2.0 + i * 0.28));

    if (i > 0) {
      ctx.fillStyle = BORDER;
      ctx.fillRect(cx + 32, ry - 14, cw - 64, 1);
    }

    ctx.fillStyle = TEXT;
    ctx.font = '600 21px ' + MONO;
    ctx.fillText(c.id, cx + 36, ry + 32);
    ctx.fillStyle = MUTED;
    ctx.font = '400 17px ' + SANS;
    ctx.fillText(c.sub, cx + 36, ry + 64);

    const bwN = (c.naive / maxMs) * barMaxW * rp;
    const bwO = (c.opt / maxMs) * barMaxW * rp;
    const bwW = (c.wasm / maxMs) * barMaxW * rp;

    ctx.fillStyle = '#475066';
    rr(barX, ry + 4, Math.max(4, bwN), 21, 4); ctx.fill();
    ctx.fillStyle = MUTED; ctx.font = '400 17px ' + MONO;
    ctx.fillText(c.naive.toFixed(3) + ' ms', barX + bwN + 12, ry + 20);

    ctx.fillStyle = ACCENT;
    rr(barX, ry + 33, Math.max(4, bwO), 21, 4); ctx.fill();
    ctx.fillStyle = TEXT; ctx.font = '600 17px ' + MONO;
    ctx.fillText(c.opt.toFixed(3) + ' ms', barX + bwO + 12, ry + 49);

    ctx.fillStyle = GREEN;
    rr(barX, ry + 62, Math.max(4, bwW), 21, 4); ctx.fill();
    ctx.fillStyle = TEXT2; ctx.font = '400 17px ' + MONO;
    ctx.fillText(c.wasm.toFixed(3) + ' ms', barX + bwW + 12, ry + 78);

    ctx.textAlign = 'right';
    ctx.fillStyle = TEXT;
    ctx.font = '700 34px ' + MONO;
    ctx.fillText(c.speedup, cx + cw - 40, ry + 42);
    ctx.fillStyle = c.win ? GREEN : TEXT2;
    ctx.font = '500 18px ' + SANS;
    ctx.fillText(c.note, cx + cw - 40, ry + 74);
    ctx.textAlign = 'left';
  }
  ctx.restore();
}

// Scene 5: 3 Pure-JS OSS Library Case Studies
function drawOssCases(lt, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  const hp = easeOut(seg(lt, 0, 0.7));

  ctx.fillStyle = ACCENT;
  ctx.font = '500 18px ' + MONO;
  ctx.fillText('05 / 真实纯 JS 开源库本地补丁评测（Apple M4 Max · Node v22 · 10 轮纯净 ABBA）', 84, 132 + (1 - hp) * 12);
  ctx.fillStyle = TEXT;
  ctx.font = '600 44px ' + SANS;
  ctx.fillText('不适合 WASM FFI 的解析与序列化库：全量单测 100% 通过', 84, 190 + (1 - hp) * 12);

  const libs = [
    {
      name: 'eemeli/yaml',
      meta: 'commit 528ef30d · 3,413 项单测全绿 · 0 lint',
      peak: '+192%',
      rows: [
        ['openapi-stringify', '4.26 → 1.46 ms', '+192%', 1.92],
        ['k8s-parseAll',      '2.75 → 1.68 ms', '+64%',  0.64],
        ['lockfile-parse',    '6.25 → 3.90 ms', '+60%',  0.60],
        ['ci-workflow-parse', '0.98 → 0.63 ms', '+55%',  0.55],
        ['openapi-parse',     '3.83 → 2.55 ms', '+50%',  0.50],
      ],
      fixes: [
        '词典模式 CST 对象从 160 降至 0',
        '修复 resolveBlockMap 隐藏 O(N²) 查重',
        '跳过默认 stringify 无效全量 AST visit()',
      ],
      t0: 0.4,
    },
    {
      name: 'fast-xml-parser',
      meta: 'v5.12.2 · 343 specs + 97.2 MB XML 全过',
      peak: '+181%',
      rows: [
        ['rss-parse-cdata',     '3.27 → 1.16 ms', '+181%', 1.81],
        ['soap-parse-ns',       '5.63 → 2.01 ms', '+181%', 1.81],
        ['catalog-parse-attrs', '7.09 → 2.79 ms', '+154%', 1.54],
        ['xml-validate',        '2.97 → 1.33 ms', '+123%', 1.23],
      ],
      fixes: [
        '无自定义回调时跳过 Matcher 压栈与拼接',
        '逐字符拼接改为 indexOf("<") 批量切片',
        '单遍属性扫描 + 跨次复用 EntityDecoder',
      ],
      t0: 1.0,
    },
    {
      name: 'markdown-it',
      meta: 'v15.2.2 · 654 CommonMark + 343 单测全绿',
      peak: '+92%',
      rows: [
        ['gfm-tables',           '10.88 → 5.67 ms', '+92%', 0.92],
        ['tech-docs',            '3.60 → 2.13 ms',  '+69%', 0.69],
        ['commonmark-html-refs', '0.97 → 0.62 ms',  '+57%', 0.57],
        ['blog-typogr-linkify',  '4.26 → 2.80 ms',  '+52%', 0.52],
        ['chat-llm',             '2.95 → 1.98 ms',  '+49%', 0.49],
      ],
      fixes: [
        '消除热构造器 57 处 _defineProperty 开销',
        '128 项 ASCII 字符码内联规则分发表',
        'normalizeLink ASCII 快路径与单遍 escapeHtml',
      ],
      t0: 1.6,
    },
  ];

  const cw = 556, ch = 710, gap = 42;
  for (let i = 0; i < libs.length; i++) {
    const lib = libs[i];
    const cp = easeOut(seg(lt, lib.t0, lib.t0 + 0.9));
    const bp = easeOut(seg(lt, lib.t0 + 0.5, lib.t0 + 2.2));
    const x = 84 + i * (cw + gap);
    const y = 232 + (1 - cp) * 22;

    ctx.save();
    ctx.globalAlpha = alpha * cp;

    rr(x, y, cw, ch, 14);
    ctx.fillStyle = CARD;
    ctx.fill();
    ctx.strokeStyle = BORDER_STRONG;
    ctx.stroke();

    ctx.fillStyle = TEXT;
    ctx.font = '600 28px ' + MONO;
    ctx.fillText(lib.name, x + 30, y + 54);

    ctx.textAlign = 'right';
    ctx.fillStyle = GREEN;
    ctx.font = '700 34px ' + MONO;
    ctx.fillText(lib.peak, x + cw - 30, y + 56);
    ctx.textAlign = 'left';

    ctx.fillStyle = MUTED;
    ctx.font = '400 16px ' + SANS;
    ctx.fillText(lib.meta, x + 30, y + 88);

    ctx.fillStyle = BORDER;
    ctx.fillRect(x + 30, y + 110, cw - 60, 1);

    for (let r = 0; r < lib.rows.length; r++) {
      const [id, times, spd, val] = lib.rows[r];
      const ry = y + 150 + r * 74;

      ctx.fillStyle = TEXT;
      ctx.font = '500 19px ' + MONO;
      ctx.fillText(id, x + 30, ry);

      ctx.textAlign = 'right';
      ctx.fillStyle = ACCENT;
      ctx.font = '600 20px ' + MONO;
      ctx.fillText(spd, x + cw - 30, ry);
      ctx.textAlign = 'left';

      ctx.fillStyle = MUTED;
      ctx.font = '400 15px ' + MONO;
      ctx.fillText(times, x + 30, ry + 24);

      const bx = x + 30, by = ry + 36, bw = cw - 60;
      ctx.fillStyle = RAISED;
      rr(bx, by, bw, 8, 4); ctx.fill();
      ctx.fillStyle = ACCENT;
      rr(bx, by, Math.max(8, bw * clamp((val / 2.0) * bp)), 8, 4); ctx.fill();
    }

    ctx.fillStyle = BORDER;
    ctx.fillRect(x + 30, y + 536, cw - 60, 1);
    ctx.fillStyle = TEXT2;
    ctx.font = '600 16px ' + SANS;
    ctx.fillText('核心 V8 修复', x + 30, y + 570);
    ctx.font = '400 17.5px ' + SANS;
    ctx.fillStyle = MUTED;
    for (let f = 0; f < lib.fixes.length; f++) {
      ctx.fillText('·  ' + lib.fixes[f], x + 30, y + 606 + f * 32);
    }

    ctx.restore();
  }
  ctx.restore();
}

// Scene 6: Outro / Install CTA
function drawOutro(lt, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  const p = easeOut(seg(lt, 0, 0.8));

  ctx.textAlign = 'center';
  ctx.fillStyle = ACCENT;
  ctx.font = '500 21px ' + MONO;
  ctx.fillText('OPEN-SOURCE AGENT SKILL · MIT LICENSE', W / 2, 270 + (1 - p) * 16);

  ctx.fillStyle = TEXT;
  ctx.font = '600 72px ' + MONO;
  ctx.fillText('js-v8-turbo-skill', W / 2, 368 + (1 - p) * 20);

  ctx.fillStyle = TEXT2;
  ctx.font = '400 26px ' + SANS;
  ctx.fillText('兼容 Codex · Claude Code · Cursor · OpenCode', W / 2, 430 + (1 - p) * 16);

  // Command card
  const cw = 840, ch = 84, cx = (W - cw) / 2, cy = 492;
  rr(cx, cy, cw, ch, 14);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.font = '500 28px ' + MONO;
  ctx.fillStyle = TEXT;
  ctx.fillText('$ npx skills add deepkolos/js-v8-turbo-skill', W / 2, cy + 52);

  // Links row
  ctx.fillStyle = TEXT2;
  ctx.font = '400 22px ' + MONO;
  ctx.fillText('GitHub:  github.com/deepkolos/js-v8-turbo-skill', W / 2, 650);
  ctx.fillStyle = GREEN;
  ctx.fillText('项目主页:  deepkolos.github.io/js-v8-turbo-skill/?lang=zh', W / 2, 694);

  ctx.fillStyle = MUTED;
  ctx.font = '400 20px ' + SANS;
  ctx.fillText('所有基准脚本、Rust WASM 源码与开源库补丁均已开源，欢迎一键三连 & Star', W / 2, 774);
  ctx.textAlign = 'left';
  ctx.restore();
}

const DRAW_MAP = {
  'hook': drawHook,
  'code-traps': drawCodeTraps,
  'workflow': drawWorkflow,
  'webview-bench': drawWebViewBench,
  'oss-cases': drawOssCases,
  'outro': drawOutro,
};

window.renderAt = function (t) {
  drawBackdrop();

  const fade = 0.35;
  let activeTag = TIMELINE[0].tag;
  for (const sc of TIMELINE) {
    if (t >= sc.start) activeTag = sc.tag;
  }
  drawTopBar(t, activeTag);

  for (let i = 0; i < TIMELINE.length; i++) {
    const sc = TIMELINE[i];
    const isFirst = i === 0;
    const isLast = i === TIMELINE.length - 1;
    const winStart = isFirst ? 0 : sc.start;
    const winEnd = isLast ? TOTAL_DUR + 1 : sc.end + fade;
    if (t >= winStart && t <= winEnd) {
      const aIn = isFirst ? 1 : seg(t, sc.start, sc.start + fade);
      const aOut = isLast ? 1 : (t < sc.end ? 1 : 1 - seg(t, sc.end, sc.end + fade));
      const a = Math.min(aIn, aOut);
      if (a > 0.001) {
        DRAW_MAP[sc.id](Math.max(0, t - sc.start), a);
      }
    }
  }

  drawSubtitle(t);
};

window.renderAt(0);
</script>
</body>
</html>`;

// ---------------------------------------------------------------------------
// Step 3: Render frames via Headless Chrome CDP -> pipe directly into ffmpeg
//         with synchronized AAC narration track -> Bilibili 1080p MP4
// ---------------------------------------------------------------------------
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(STAGE_HTML);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const stageUrl = `http://127.0.0.1:${port}/`;

const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'v8-bili-chrome-'));
const cdpPort = 9240;
const chrome = spawn(CHROME_PATH, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${chromeProfile}`,
  `--window-size=${WIDTH},${HEIGHT}`,
  '--hide-scrollbars',
  stageUrl,
], { stdio: 'ignore' });

async function waitForWs() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const page = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for Chrome CDP');
}

const ws = new WebSocket(await waitForWs());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let msgId = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) reject(new Error(m.error.message));
    else resolve(m.result);
  }
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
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
  throw new Error('Stage HTML script error: ' + JSON.stringify(chk));
}

const outMp4 = path.join(outDir, 'bilibili-intro-zh.mp4');
const coverPng = path.join(outDir, 'bilibili-cover-zh.png');

const ff = spawn('ffmpeg', [
  '-y',
  '-f', 'image2pipe',
  '-vcodec', 'png',
  '-r', String(FPS),
  '-i', '-',
  '-i', masterAudio,
  '-c:v', 'libx264',
  '-pix_fmt', 'yuv420p',
  '-preset', 'medium',
  '-crf', '18',
  '-c:a', 'copy',
  '-shortest',
  '-movflags', '+faststart',
  outMp4,
], { stdio: ['pipe', 'ignore', 'pipe'] });

let ffErr = '';
ff.stderr.on('data', (d) => { ffErr += d.toString(); });

// Preview stills for every scene so we can visually inspect!
const previewTargets = new Map();
for (const sc of timeline) {
  const mid = Math.min(totalFrames - 1, Math.round(((sc.start + sc.end) * 0.55) * FPS));
  previewTargets.set(mid, `/tmp/bili-preview-${sc.id}.png`);
}
const coverFrame = Math.round((timeline[0].start + 4.8) * FPS);

// Determine whether timestamp `t` has active motion or subtitle transitions
function isDynamicAt(t) {
  const fade = 0.45;
  for (const sc of timeline) {
    const lt = t - sc.start;
    if (t >= sc.start - 0.1 && t <= sc.start + 5.2) return true; // entrance & card animations
    if (sc.id === 'code-traps' && lt >= 0 && lt <= 12.2) return true;
    if (sc.id === 'workflow' && lt >= 0 && lt <= 9.2) return true;
    if (t >= sc.end - 0.1 && t <= sc.end + fade + 0.1) return true; // scene crossfade
    for (const sb of sc.subs) {
      if (Math.abs(t - sb.start) < 0.14 || Math.abs(t - sb.end) < 0.14) return true;
    }
  }
  return false;
}

console.log(`Rendering ${totalFrames} frames (1920x1080 @ ${FPS}fps, lossless PNG + smart static-hold)...`);
const tStart = performance.now();
let lastBuf = null;
let capturedCount = 0;

for (let f = 0; f < totalFrames; f++) {
  const t = f / FPS;
  const needCapture =
    lastBuf === null ||
    f === coverFrame ||
    previewTargets.has(f) ||
    f === totalFrames - 1 ||
    isDynamicAt(t) ||
    f % 6 === 0;

  let buf = lastBuf;
  if (needCapture) {
    const ev = await send('Runtime.evaluate', { expression: `window.renderAt(${t.toFixed(4)})` });
    if (ev.exceptionDetails) {
      throw new Error('renderAt exception: ' + JSON.stringify(ev.exceptionDetails));
    }
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    buf = Buffer.from(data, 'base64');
    lastBuf = buf;
    capturedCount++;
  }

  if (f === coverFrame) fs.writeFileSync(coverPng, buf);
  if (previewTargets.has(f)) fs.writeFileSync(previewTargets.get(f), buf);

  if (!ff.stdin.write(buf)) {
    await new Promise((r) => ff.stdin.once('drain', r));
  }
  if ((f + 1) % 300 === 0 || f === totalFrames - 1) {
    const pct = (((f + 1) / totalFrames) * 100).toFixed(0);
    const elapsed = ((performance.now() - tStart) / 1000).toFixed(1);
    process.stdout.write(`  frame ${f + 1}/${totalFrames} (${pct}%, captured=${capturedCount}, ${elapsed}s)\n`);
  }
}

ff.stdin.end();
const ffCode = await new Promise((r) => ff.on('close', r));
ws.close();
chrome.kill('SIGTERM');
server.close();

if (ffCode !== 0) {
  console.error('ffmpeg mux failed:', ffErr);
  process.exit(1);
}

console.log('\nGenerated Bilibili package:');
for (const fp of [outMp4, coverPng]) {
  console.log(`  ${path.relative(repoRoot, fp)} (${(fs.statSync(fp).size / 1024).toFixed(1)} KB)`);
}
