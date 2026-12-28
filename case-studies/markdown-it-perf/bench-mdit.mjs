#!/usr/bin/env node
/**
 * Clean ABBA Benchmark Harness for `markdown-it` (Baseline vs Candidate)
 *
 * Production Markdown workloads:
 *   1. tech-docs      — Technical documentation (headings, fences, inline code, links, lists, emphasis)
 *   2. gfm-tables     — Dense GFM tables, strikethrough, autolinks & task-like lists
 *   3. blog-typogr    — Long-form prose with `typographer: true` (smartquotes, replacements) + `linkify: true`
 *   4. chat-llm       — LLM streaming-style Markdown replies (nested lists, bold/italic, code blocks, links)
 *   5. commonmark-spec — Official CommonMark spec-like mix (blockquotes, ref links, HTML, entities)
 */
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const opts = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    return m ? [m[1], m[2] ?? '1'] : [a, '1'];
  })
);

const BASE_ENTRY = path.resolve(opts.baseline || './baseline/dist/markdown-it.mjs');
const CAND_ENTRY = path.resolve(opts.candidate || './candidate/dist/markdown-it.mjs');
const SINGLE_MODE = opts.single || '';

function generateWorkloads() {
  // 1. Technical documentation (~130 KB)
  const techDocs = Array.from({ length: 160 }, (_, i) => `
## ${i + 1}. Engine Architecture: **Module ${i}** & _Pipeline_

The \`Stage_${i}\` component processes **high-throughput** streams with \`O(1)\` hidden-class dispatch.
See [API Reference](https://docs.example.com/api/stage-${i} "Stage ${i} Docs") and [RFC #${1000 + i}](https://specs.example.com/rfc/${i}).

- **Fast path**: avoids *megamorphic* ICs on \`token_${i}.type\` &amp; \`state.src\`
- **Safe fallback**: preserves \`UTF-8\` &lt;entities&gt; and \`nested [links](https://a.test)\`
  - Sub-item A for stage ${i} with \`inline_code_${i}(x, y)\`
  - Sub-item B referencing \`Buffer.from(input)\`

\`\`\`ts
export function runStage_${i}(input: string, flags = ${i % 4}): number {
  let acc = 0;
  for (let k = 0; k < input.length; k++) {
    acc = (acc * 31 + input.charCodeAt(k)) | 0;
  }
  return acc ^ flags;
}
\`\`\`
`).join('\n');

  // 2. Dense GFM Tables & Strikethrough (~100 KB)
  const tableHeader = `| Metric | Baseline | Candidate | Delta | Status | Notes |\n| :--- | ---: | ---: | ---: | :---: | :--- |\n`;
  const gfmTables = Array.from({ length: 45 }, (_, s) => {
    const rows = Array.from({ length: 20 }, (_, r) =>
      `| \`bench_${s}_${r}\` | ${(10 + r * 0.42).toFixed(2)} ms | **${(4 + r * 0.18).toFixed(2)} ms** | ~~+${r}%~~ **-${35 + (r % 20)}%** | PASS | See [log-${s}-${r}](https://ci.example.com/run/${s}/${r}) &amp; \`sha:${(s * 31 + r).toString(16)}\` |`
    ).join('\n');
    return `### Suite ${s}: Release Benchmarks\n\n${tableHeader}${rows}\n`;
  }).join('\n');

  // 3. Long-form blog with typographer + linkify (~110 KB)
  const blogTypogr = Array.from({ length: 180 }, (_, i) => `
### Chapter ${i}: "Modern JIT Compilers" --- What Really Happens?

When engineers say "JavaScript is slow", they're usually looking at unoptimized paths -- e.g., dynamic property keys, holey arrays, or polymorphic call sites...
In practice, V8's Maglev & TurboFan (c) 2026 compile monomorphic loops into tight machine code.

Check https://v8.dev/blog/elements-kinds?ref=${i} or contact perf-team-${i % 10}@example.org for details.
> "Premature optimization is the root of all evil --- except when you actually measure with a profiler."
> --- _Notes on Performance #${i}_
`).join('\n');

  // 4. LLM / Chat Markdown output (~115 KB)
  const chatLlm = Array.from({ length: 150 }, (_, i) => `
#### Answer #${i}

Here's how to fix **Issue #${i}** step by step:

1. Inspect the hot function \`processItem_${i}()\` using \`--trace-deopt-verbose\`.
2. Ensure all objects share **one V8 Map** (*hidden class*) — avoid conditional spreads like \`{ ...(x ? { x } : {}) }\`.
3. Verify with [the benchmark suite](https://github.com/example/repo/issues/${i}):
   - Run \`npm test\` to confirm *zero* regressions.
   - Compare **ABBA** medians (` + '`' + `base -> cand -> cand -> base` + '`' + `).

> **Tip:** If \`Math.imul\` is used inside an \`Int32Array\` loop, TurboFan emits native 32-bit integer instructions.

\`\`\`js
const pool_${i} = new Array(64);
for (let j = 0; j < 64; j++) pool_${i}[j] = { id: j, val: 0.0, active: false };
\`\`\`
`).join('\n');

  // 5. Reference links, HTML inline/block, blockquotes & entities (~90 KB)
  const refs = Array.from({ length: 120 }, (_, i) =>
    `[ref-${i}]: https://example.com/ref/${i} "Reference Title ${i}"`
  ).join('\n');
  const commonmarkMix = Array.from({ length: 120 }, (_, i) => `
> ### Blockquote Section ${i}
>
> Using a [reference link][ref-${i}] alongside <span class="badge">v${i % 9}.0</span> and entities: &copy; &mdash; &#x2713; &#8594;.
> Escaped chars: \\*not italic\\*, \\[not link\\], \\\`not code\\\`.
>
> <div class="note">Raw HTML block ${i} with <strong>markup</strong></div>
`).join('\n') + '\n\n' + refs + '\n';

  return { techDocs, gfmTables, blogTypogr, chatLlm, commonmarkMix };
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const BaseMd = (await import(pathToFileURL(BASE_ENTRY).href)).default;
const CandMd = SINGLE_MODE === 'baseline' ? BaseMd : (await import(pathToFileURL(CAND_ENTRY).href)).default;

const { techDocs, gfmTables, blogTypogr, chatLlm, commonmarkMix } = generateWorkloads();

const makeInstances = (MD) => ({
  defaultMd: new MD({ html: false, linkify: false, typographer: false }),
  htmlMd: new MD({ html: true, linkify: false, typographer: false }),
  fullMd: new MD({ html: true, linkify: true, typographer: true }),
});

const baseI = makeInstances(BaseMd);
const candI = makeInstances(CandMd);

const cases = [
  {
    id: 'tech-docs',
    desc: `Technical docs (${(techDocs.length / 1024).toFixed(0)} KB, default)`,
    run: (I) => I.defaultMd.render(techDocs),
    reps: 10,
  },
  {
    id: 'gfm-tables',
    desc: `Dense GFM tables (${(gfmTables.length / 1024).toFixed(0)} KB, default)`,
    run: (I) => I.defaultMd.render(gfmTables),
    reps: 10,
  },
  {
    id: 'blog-typogr-linkify',
    desc: `Blog prose + typographer + linkify (${(blogTypogr.length / 1024).toFixed(0)} KB)`,
    run: (I) => I.fullMd.render(blogTypogr),
    reps: 8,
  },
  {
    id: 'chat-llm',
    desc: `LLM chat Markdown (${(chatLlm.length / 1024).toFixed(0)} KB, default)`,
    run: (I) => I.defaultMd.render(chatLlm),
    reps: 10,
  },
  {
    id: 'commonmark-html-refs',
    desc: `Blockquotes + HTML + ref links + entities (${(commonmarkMix.length / 1024).toFixed(0)} KB)`,
    run: (I) => I.htmlMd.render(commonmarkMix),
    reps: 10,
  },
];

if (SINGLE_MODE) {
  const I = SINGLE_MODE === 'baseline' ? baseI : candI;
  const targetCases = opts.case ? cases.filter((c) => c.id === opts.case) : cases;
  for (const c of targetCases) {
    let out = '';
    for (let i = 0; i < c.reps * 2; i++) out = c.run(I);
    console.log(`[${SINGLE_MODE}] ${c.id}: len=${out.length}`);
  }
  process.exit(0);
}

const rounds = Number(opts.rounds || 8);
const warmup = Number(opts.warmup || 4);
const targetCases = opts.case ? cases.filter((c) => c.id === opts.case) : cases;

console.log(`Environment: Node ${process.version} | V8 ${process.versions.v8} | ${os.platform()}-${os.arch()} | ${os.cpus()[0]?.model || 'unknown'}`);
console.log(`Protocol: Clean V8 ABBA (${rounds} rounds, ${warmup} warmups, median ms/call)\n`);
console.log('| Workload | Baseline (ms) | Candidate (ms) | Speedup | Parity |');
console.log('| :--- | ---: | ---: | ---: | :---: |');

for (const c of targetCases) {
  const expected = c.run(baseI);
  const actual = c.run(candI);
  if (expected !== actual) {
    const idx = [...expected].findIndex((ch, k) => ch !== actual[k]);
    throw new Error(`OUTPUT MISMATCH in ${c.id} at char ${idx}:\nEXP: ${expected.slice(Math.max(0, idx - 40), idx + 80)}\nACT: ${actual.slice(Math.max(0, idx - 40), idx + 80)}`);
  }

  for (let w = 0; w < warmup; w++) {
    c.run(baseI);
    c.run(candI);
  }

  const baseSamples = [];
  const candSamples = [];
  for (let r = 0; r < rounds; r++) {
    const order = r % 2 === 0 ? ['base', 'cand', 'cand', 'base'] : ['cand', 'base', 'base', 'cand'];
    for (const which of order) {
      const I = which === 'base' ? baseI : candI;
      const t0 = performance.now();
      for (let k = 0; k < c.reps; k++) c.run(I);
      const ms = (performance.now() - t0) / c.reps;
      if (which === 'base') baseSamples.push(ms);
      else candSamples.push(ms);
    }
  }

  const bMs = median(baseSamples);
  const cMs = median(candSamples);
  console.log(`| \`${c.id}\` | ${bMs.toFixed(3)} | ${cMs.toFixed(3)} | **+${Math.round((bMs / cMs - 1) * 100)}%** | PASS |`);
}
