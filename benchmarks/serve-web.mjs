#!/usr/bin/env node
/**
 * Minimal static HTTP server for running `benchmarks/web/index.html` in a
 * desktop browser or mobile WebView (via `adb reverse tcp:<port> tcp:<port>`).
 *
 * Usage:
 *   node benchmarks/serve-web.mjs [--port=4188] [--exit-on-report] [--out=result.json]
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const opts = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    return m ? [m[1], m[2] ?? '1'] : [a, '1'];
  })
);

const PORT = Number(opts.port || 4188);
const EXIT_ON_REPORT = Boolean(opts['exit-on-report']);
const OUT_PATH = opts.out ? path.resolve(opts.out) : null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);

  if (req.method === 'POST' && url.pathname === '/__report') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
      if (OUT_PATH) {
        fs.writeFileSync(OUT_PATH, body, 'utf8');
      }
      console.log('=== BENCHMARK REPORT RECEIVED ===');
      console.log(body);
      if (EXIT_ON_REPORT) {
        server.close(() => process.exit(0));
      }
    });
    return;
  }

  let relPath = url.pathname === '/' ? '/web/index.html' : url.pathname;
  const target = path.resolve(__dirname, '.' + relPath);
  if (!target.startsWith(__dirname) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = path.extname(target);
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  fs.createReadStream(target).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Serving benchmarks at http://127.0.0.1:${PORT}/web/index.html`);
});
