// Vercel serverless entrypoint (Node runtime).
// Two modes:
// 1) Redis mode (default): full web+API on Vercel, shared state in Upstash Redis, worker.js elsewhere.
// 2) Proxy mode (BACKEND_URL set): Vercel serves static files and proxies dynamic routes to a
//    full Nevercry Studio Node process (local.js + embedded worker + data/db.json) on another host.
import fs from 'node:fs';
import path from 'node:path';
import { loadEnvFile, getConfig, ROOT } from '../lib/config.js';
import { storeFromEnv } from '../lib/store.js';
import { createApp } from '../lib/app.js';

loadEnvFile();

let cached = null;
function getApp() {
  if (cached) return cached;
  const config = getConfig();
  const store = storeFromEnv();
  cached = createApp({ store, config });
  return cached;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8'
};

function servePublic(req, res, url) {
  const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
  const type = TYPES[path.extname(pathname)];
  if (!type) return false;
  const publicDir = path.join(ROOT, 'public');
  const file = path.join(publicDir, path.normalize(pathname));
  if (!file.startsWith(publicDir + path.sep)) return false;
  try {
    const body = fs.readFileSync(file);
    const cache = /\.(html|js|css)$/.test(pathname) ? 'no-cache' : 'public, max-age=300';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

async function readBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1024 * 1024) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(c);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

async function proxyToBackend(req, res, url) {
  const backend = process.env.BACKEND_URL.replace(/\/$/, '');
  const target = new URL(req.url, backend);
  const headers = { ...req.headers };
  delete headers.host;
  delete headers['content-length'];
  delete headers.connection;
  const originalHost = req.headers['x-forwarded-host'] || req.headers.host || '';
  headers['x-forwarded-host'] = originalHost;
  headers['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || 'https';
  if (process.env.PROXY_SECRET) headers['x-proxy-secret'] = process.env.PROXY_SECRET;
  const body = await readBody(req);
  let r;
  try {
    r = await fetch(target, { method: req.method, headers, body, redirect: 'manual' });
  } catch (e) {
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ error: 'Presence backend unreachable' }));
  }
  const outHeaders = {};
  for (const [k, v] of r.headers) {
    if (['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length'].includes(k)) continue;
    if (k === 'set-cookie') continue;
    outHeaders[k] = v;
  }
  const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
  if (cookies.length) outHeaders['set-cookie'] = cookies;
  const buf = Buffer.from(await r.arrayBuffer());
  res.writeHead(r.status, outHeaders);
  res.end(buf);
}

export default async function handler(req, res) {
  if (!process.env.BACKEND_URL) return getApp().handle(req, res);
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const url = new URL(req.url, `${proto}://${host}`);
  const p = url.pathname;
  const dynamic = p === '/login' || p === '/logout' || p === '/site-links.js' || p.startsWith('/auth/') || p.startsWith('/api/') || p.startsWith('/media/');
  if (dynamic) return proxyToBackend(req, res, url);
  if (req.method === 'GET' && servePublic(req, res, url)) return;
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
}
