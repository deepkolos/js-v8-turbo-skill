#!/usr/bin/env node
/**
 * Clean ABBA Benchmark Harness for `fast-xml-parser` (Baseline vs Candidate)
 *
 * Production XML workloads:
 *   1. catalog-attrs   — E-commerce catalog with heavy attributes, entities, booleans & numbers
 *   2. rss-cdata       — RSS/Atom news feed with CDATA blocks, HTML entities & descriptions
 *   3. soap-envelope   — Deeply nested namespaced SOAP / SAML enterprise XML (removeNSPrefix)
 *   4. validate-xml    — XMLValidator.validate() on large attribute-rich XML
 *   5. build-xml       — XMLBuilder.build() serializing parsed JS object graph back to XML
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

const BASE_ENTRY = path.resolve(opts.baseline || './baseline/src/fxp.js');
const CAND_ENTRY = path.resolve(opts.candidate || './candidate/src/fxp.js');
const SINGLE_MODE = opts.single || '';

function generateWorkloads() {
  // 1. Attribute-heavy e-commerce catalog (~160 KB)
  const catalogXml = `<?xml version="1.0" encoding="UTF-8"?>\n<catalog version="2.4" region="us-east-1">\n` +
    Array.from({ length: 500 }, (_, i) =>
      `  <product id="SKU-${10000 + i}" active="${i % 2 === 0}" rating="${(3.5 + (i % 15) * 0.1).toFixed(1)}" stock="${(i * 7) % 500}">\n` +
      `    <title>Wireless Sensor &amp; Hub &lt;Gen ${i % 5}&gt; #${i}</title>\n` +
      `    <pricing currency="USD" msrp="${(49.99 + i * 0.5).toFixed(2)}" sale="${(39.99 + i * 0.4).toFixed(2)}" taxable="true"/>\n` +
      `    <tags><tag>iot</tag><tag>series-${i % 9}</tag><tag>tier-${i % 4}</tag></tags>\n` +
      `    <dimensions unit="mm" width="${80 + (i % 40)}" height="${25 + (i % 20)}" depth="${15 + (i % 15)}"/>\n` +
      `    <warehouse code="WH-${i % 12}" aisle="${i % 30}" bin="B${i % 100}"/>\n` +
      `  </product>\n`
    ).join('') +
    `</catalog>`;

  // 2. RSS/Atom feed with CDATA, comments & entities (~140 KB)
  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">\n  <channel>\n    <title>Engineering &amp; Performance Digest</title>\n    <link>https://example.com/feed</link>\n` +
    Array.from({ length: 260 }, (_, i) =>
      `    <!-- Entry ${i} -->\n` +
      `    <item>\n` +
      `      <guid isPermaLink="false">post-${i}</guid>\n` +
      `      <title>Deep Dive #${i}: V8 JIT &amp; Inline Caches &quot;Part ${i % 4}&quot;</title>\n` +
      `      <author>eng-${i % 15}@example.com</author>\n` +
      `      <pubDate>Mon, 28 Dec 2026 09:${String(i % 60).padStart(2, '0')}:00 GMT</pubDate>\n` +
      `      <category domain="tech">performance</category>\n` +
      `      <category domain="lang">javascript</category>\n` +
      `      <description><![CDATA[<p>Article ${i}: Analyzing <b>hidden classes</b>, elements kinds, and monomorphic IC paths for node ${i}.</p>]]></description>\n` +
      `    </item>\n`
    ).join('') +
    `  </channel>\n</rss>`;

  // 3. Namespaced SOAP / Enterprise XML (~130 KB)
  const soapXml = `<?xml version="1.0" encoding="UTF-8"?>\n<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ord="http://example.com/orders">\n  <soap:Header>\n    <ord:AuthToken tenant="acme" role="admin">tok_9876543210</ord:AuthToken>\n  </soap:Header>\n  <soap:Body>\n    <ord:BatchSyncResponse batchId="B-2026-1228" count="400">\n` +
    Array.from({ length: 400 }, (_, i) =>
      `      <ord:Order orderId="ORD-${i}" status="${i % 3 === 0 ? 'SHIPPED' : 'PENDING'}" priority="${i % 5}">\n` +
      `        <ord:Customer id="C-${i % 80}" vip="${i % 4 === 0}">Customer ${i % 80}</ord:Customer>\n` +
      `        <ord:Amount currency="EUR">${(120.5 + i * 2.25).toFixed(2)}</ord:Amount>\n` +
      `        <ord:LineItems>\n` +
      `          <ord:Line sku="A${i}" qty="${(i % 5) + 1}" price="19.95"/>\n` +
      `          <ord:Line sku="B${i}" qty="${(i % 3) + 1}" price="42.50"/>\n` +
      `        </ord:LineItems>\n` +
      `      </ord:Order>\n`
    ).join('') +
    `    </ord:BatchSyncResponse>\n  </soap:Body>\n</soap:Envelope>`;

  return { catalogXml, rssXml, soapXml };
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const baseMod = await import(pathToFileURL(BASE_ENTRY).href);
const candMod = SINGLE_MODE === 'baseline' ? baseMod : await import(pathToFileURL(CAND_ENTRY).href);

const { catalogXml, rssXml, soapXml } = generateWorkloads();

const makeParsers = (M) => ({
  catalog: new M.XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' }),
  rss: new M.XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', cdataPropName: '__cdata' }),
  soap: new M.XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true }),
  builder: new M.XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: '@_', format: true }),
  validator: M.XMLValidator,
});

const baseP = makeParsers(baseMod);
const candP = makeParsers(candMod);
const catalogObj = baseP.catalog.parse(catalogXml);

const cases = [
  {
    id: 'catalog-parse-attrs',
    desc: `Attribute-heavy catalog (${(catalogXml.length / 1024).toFixed(0)} KB)`,
    run: (P) => P.catalog.parse(catalogXml),
    reps: 10,
  },
  {
    id: 'rss-parse-cdata',
    desc: `RSS feed + CDATA + entities (${(rssXml.length / 1024).toFixed(0)} KB)`,
    run: (P) => P.rss.parse(rssXml),
    reps: 12,
  },
  {
    id: 'soap-parse-ns',
    desc: `Namespaced SOAP batch (${(soapXml.length / 1024).toFixed(0)} KB)`,
    run: (P) => P.soap.parse(soapXml),
    reps: 10,
  },
  {
    id: 'xml-validate',
    desc: `XMLValidator.validate (${(catalogXml.length / 1024).toFixed(0)} KB)`,
    run: (P) => P.validator.validate(catalogXml),
    reps: 15,
  },
  {
    id: 'catalog-build-xml',
    desc: `XMLBuilder.build (${(catalogXml.length / 1024).toFixed(0)} KB)`,
    run: (P) => P.builder.build(catalogObj),
    reps: 12,
  },
];

if (SINGLE_MODE) {
  const P = SINGLE_MODE === 'baseline' ? baseP : candP;
  const targetCases = opts.case ? cases.filter((c) => c.id === opts.case) : cases;
  for (const c of targetCases) {
    let out;
    for (let i = 0; i < c.reps * 2; i++) out = c.run(P);
    const s = typeof out === 'string' ? out.length : JSON.stringify(out).length;
    console.log(`[${SINGLE_MODE}] ${c.id}: len=${s}`);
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
  const expected = JSON.stringify(c.run(baseP));
  const actual = JSON.stringify(c.run(candP));
  if (expected !== actual) {
    throw new Error(`OUTPUT MISMATCH in ${c.id}!`);
  }

  for (let w = 0; w < warmup; w++) {
    c.run(baseP);
    c.run(candP);
  }

  const baseSamples = [];
  const candSamples = [];
  for (let r = 0; r < rounds; r++) {
    const order = r % 2 === 0 ? ['base', 'cand', 'cand', 'base'] : ['cand', 'base', 'base', 'cand'];
    for (const which of order) {
      const P = which === 'base' ? baseP : candP;
      const t0 = performance.now();
      for (let k = 0; k < c.reps; k++) c.run(P);
      const ms = (performance.now() - t0) / c.reps;
      if (which === 'base') baseSamples.push(ms);
      else candSamples.push(ms);
    }
  }

  const bMs = median(baseSamples);
  const cMs = median(candSamples);
  console.log(`| \`${c.id}\` | ${bMs.toFixed(3)} | ${cMs.toFixed(3)} | **${(bMs / cMs).toFixed(2)}×** | PASS |`);
}
