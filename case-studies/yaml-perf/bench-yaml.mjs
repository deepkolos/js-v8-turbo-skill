#!/usr/bin/env node
/**
 * Clean ABBA Benchmark Harness for `eemeli/yaml` (Baseline vs Candidate)
 *
 * Workloads reflect real production YAML inputs:
 *   1. k8s-manifest   — Multi-document Kubernetes Deployment/Service/ConfigMap manifests
 *   2. openapi-spec   — Deeply nested OpenAPI 3.1 API specification (paths, schemas, refs)
 *   3. lockfile-yaml  — Large pnpm-lock-like flat+nested dependency map with flow arrays & quoted strings
 *   4. ci-workflow    — GitHub Actions workflow with multiline block scalars (`|`, `>`) & expressions
 *   5. stringify-obj  — Serializing a rich JS object graph back to YAML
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

const BASE_ENTRY = path.resolve(opts.baseline || './baseline/dist/index.js');
const CAND_ENTRY = path.resolve(opts.candidate || './candidate/dist/index.js');
const SINGLE_MODE = opts.single || ''; // 'baseline' | 'candidate' (useful for v8-audit.mjs)

function generateWorkloads() {
  // 1. Multi-document Kubernetes manifest (~120 KB)
  const k8sDocs = Array.from({ length: 45 }, (_, i) => `---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: worker-service-${i}
  namespace: prod-region-${i % 5}
  labels:
    app: worker-${i}
    tier: backend
    version: "v2.${i % 10}.${i % 4}"
  annotations:
    prometheus.io/scrape: "true"
    prometheus.io/port: "${9000 + i}"
spec:
  replicas: ${(i % 8) + 1}
  selector:
    matchLabels:
      app: worker-${i}
  template:
    metadata:
      labels:
        app: worker-${i}
    spec:
      containers:
        - name: app
          image: "ghcr.io/example/worker-${i}:2.${i % 7}.0"
          ports:
            - containerPort: 8080
              protocol: TCP
            - containerPort: 9090
              protocol: TCP
          env:
            - name: NODE_ENV
              value: production
            - name: LOG_LEVEL
              value: info
            - name: RETRY_LIMIT
              value: "${(i % 5) + 3}"
            - name: FEATURE_FLAGS
              value: "fast_path,strict_mode,batch_${i % 3}"
          resources:
            limits:
              cpu: "2000m"
              memory: "2Gi"
            requests:
              cpu: "500m"
              memory: "512Mi"
          livenessProbe:
            httpGet:
              path: /healthz
              port: 8080
            initialDelaySeconds: 15
            periodSeconds: 10
`).join('\n');

  // 2. Deeply nested OpenAPI 3.1 spec (~110 KB)
  const paths = Array.from({ length: 70 }, (_, i) => `  /v1/resources/${i}/{id}:
    get:
      operationId: getResource_${i}
      summary: Fetch resource ${i} with pagination and filtering
      tags: [resources, group-${i % 6}]
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
        - name: limit
          in: query
          required: false
          schema:
            type: integer
            minimum: 1
            maximum: 200
            default: 50
      responses:
        "200":
          description: Successful response for resource ${i}
          content:
            application/json:
              schema:
                type: object
                required: [id, name, score, active]
                properties:
                  id: { type: string }
                  name: { type: string }
                  score: { type: number, example: ${(i * 1.375).toFixed(3)} }
                  active: { type: boolean, default: true }
                  tags:
                    type: array
                    items: { type: string }
`).join('\n');
  const openapiYaml = `openapi: "3.1.0"
info:
  title: Platform Core API
  version: "4.12.0"
servers:
  - url: https://api.example.com
paths:
${paths}
`;

  // 3. pnpm-lock-like dependency graph (~130 KB)
  const pkgs = Array.from({ length: 300 }, (_, i) => `  '@scope/pkg-${i}@${(i % 4) + 1}.${i % 15}.${i % 9}':
    resolution: { integrity: sha512-abc${i}def${i * 7}ghi${i * 13}== }
    engines: { node: '>=18.0.0' }
    os: [linux, darwin, win32]
    cpu: [x64, arm64]
    dependencies:
      '@scope/core-util': 2.${i % 5}.0
      '@scope/logger': 1.${i % 3}.4
      'dep-alpha-${i % 20}': ^3.${i % 10}.1
      'dep-beta-${i % 15}': ~0.${i % 8}.2
    dev: ${i % 3 === 0}
`).join('\n');
  const lockfileYaml = `lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false
packages:
${pkgs}
`;

  // 4. CI Workflow with block scalars & anchors (~75 KB)
  const jobs = Array.from({ length: 50 }, (_, i) => `  job_${i}:
    name: Build & Verify Matrix ${i}
    runs-on: ubuntu-latest
    timeout-minutes: 25
    env:
      CI: true
      TARGET_SHARD: ${i}
      CACHE_KEY: "v4-shard-${i}"
    steps:
      - uses: actions/checkout@v4
      - name: Run build and tests for shard ${i}
        run: |
          set -euo pipefail
          echo "Running shard ${i}"
          npm run build -- --shard=${i}
          npm test -- --shard=${i} --reporter=verbose
      - name: Summarize output
        description: >
          This step collects build artifacts, normalizes logs across runners,
          and uploads structured diagnostics for shard ${i} without failing
          on optional coverage badges.
        if: \${{ always() && inputs.upload != 'false' }}
`).join('\n');
  const ciYaml = `name: Release Verification Pipeline
on:
  push:
    branches: [main, release/*]
  pull_request:
jobs:
${jobs}
`;

  return { k8sDocs, openapiYaml, lockfileYaml, ciYaml };
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function deepChecksum(val) {
  return JSON.stringify(val);
}

const baseMod = await import(pathToFileURL(BASE_ENTRY).href);
const candMod = SINGLE_MODE === 'baseline' ? baseMod : await import(pathToFileURL(CAND_ENTRY).href);

const { k8sDocs, openapiYaml, lockfileYaml, ciYaml } = generateWorkloads();
const stringifyObj = baseMod.parse(openapiYaml);

const cases = [
  {
    id: 'k8s-parseAll',
    desc: `Multi-doc K8s manifests (${(k8sDocs.length / 1024).toFixed(0)} KB, 45 docs)`,
    run: (Y) => Y.parseAllDocuments(k8sDocs).map((d) => d.toJS()),
    reps: 6,
  },
  {
    id: 'openapi-parse',
    desc: `Nested OpenAPI 3.1 spec (${(openapiYaml.length / 1024).toFixed(0)} KB)`,
    run: (Y) => Y.parse(openapiYaml),
    reps: 6,
  },
  {
    id: 'lockfile-parse',
    desc: `Lockfile map + flow collections (${(lockfileYaml.length / 1024).toFixed(0)} KB)`,
    run: (Y) => Y.parse(lockfileYaml),
    reps: 5,
  },
  {
    id: 'ci-workflow-parse',
    desc: `CI workflow + block scalars (${(ciYaml.length / 1024).toFixed(0)} KB)`,
    run: (Y) => Y.parse(ciYaml),
    reps: 8,
  },
  {
    id: 'openapi-stringify',
    desc: `Stringify OpenAPI JS object graph`,
    run: (Y) => Y.stringify(stringifyObj),
    reps: 8,
  },
];

if (SINGLE_MODE) {
  const mod = SINGLE_MODE === 'baseline' ? baseMod : candMod;
  const targetCases = opts.case ? cases.filter((c) => c.id === opts.case) : cases;
  for (const c of targetCases) {
    let out;
    for (let i = 0; i < c.reps * 2; i++) out = c.run(mod);
    console.log(`[${SINGLE_MODE}] ${c.id}: len=${typeof out === 'string' ? out.length : JSON.stringify(out).length}`);
  }
  process.exit(0);
}

const rounds = Number(opts.rounds || 6);
const warmup = Number(opts.warmup || 3);
const targetCases = opts.case ? cases.filter((c) => c.id === opts.case) : cases;

console.log(`Environment: Node ${process.version} | V8 ${process.versions.v8} | ${os.platform()}-${os.arch()} | ${os.cpus()[0]?.model || 'unknown'}`);
console.log(`Protocol: Clean V8 ABBA (${rounds} rounds, ${warmup} warmups, median ms/call)\n`);
console.log('| Workload | Baseline (ms) | Candidate (ms) | Speedup | Parity |');
console.log('| :--- | ---: | ---: | ---: | :---: |');

const rows = [];
for (const c of targetCases) {
  const expected = deepChecksum(c.run(baseMod));
  const actual = deepChecksum(c.run(candMod));
  const parity = expected === actual;
  if (!parity) {
    throw new Error(`OUTPUT MISMATCH in ${c.id}!`);
  }

  for (let w = 0; w < warmup; w++) {
    c.run(baseMod);
    c.run(candMod);
  }

  const baseSamples = [];
  const candSamples = [];
  for (let r = 0; r < rounds; r++) {
    // ABBA per round pair
    const order = r % 2 === 0 ? ['base', 'cand', 'cand', 'base'] : ['cand', 'base', 'base', 'cand'];
    for (const which of order) {
      const mod = which === 'base' ? baseMod : candMod;
      const t0 = performance.now();
      for (let k = 0; k < c.reps; k++) c.run(mod);
      const ms = (performance.now() - t0) / c.reps;
      if (which === 'base') baseSamples.push(ms);
      else candSamples.push(ms);
    }
  }

  const bMs = median(baseSamples);
  const cMs = median(candSamples);
  const spd = bMs / cMs;
  rows.push({ id: c.id, bMs, cMs, spd });
  console.log(`| \`${c.id}\` | ${bMs.toFixed(3)} | ${cMs.toFixed(3)} | **+${Math.round((spd - 1) * 100)}%** | PASS |`);
}

if (opts.json) {
  console.log('\n__JSON__' + JSON.stringify(rows));
}
