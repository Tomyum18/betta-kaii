'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { URL } = require('url');
const chat = require('../api/_lib/chat');
const products = require('../api/_lib/products');
const sync = require('../api/_lib/sync');
const config = require('../api/config');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  text.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const eq = trimmed.indexOf('=');
    if (eq < 1) return;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  });
}

loadEnvFile(path.join(ROOT, '.env'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.ico': 'image/x-icon'
};

function safeFile(urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0]);
  let rel = decoded === '/' ? '/index.html' : decoded;
  if (rel.endsWith('/')) rel += 'index.html';
  const full = path.normalize(path.join(ROOT, rel));
  if (!full.startsWith(ROOT)) return null;
  return full;
}

function serveLocalMedia(req, res, urlPath) {
  const rel = decodeURIComponent(urlPath.replace(/^\/product-media\//, ''));
  const full = path.normalize(path.join(products.mediaDir(), rel));
  if (!full.startsWith(products.mediaDir()) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Not found');
    return;
  }
  const ext = path.extname(full).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  fs.createReadStream(full).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  if (url.pathname === '/api/products' || url.pathname === '/api/products/') {
    req.query = Object.fromEntries(url.searchParams.entries());
    return products.handle(req, res);
  }
  if (url.pathname === '/api/config' || url.pathname === '/api/config/') {
    return config(req, res);
  }
  if (url.pathname.startsWith('/api/sync/')) {
    const action = url.pathname.slice('/api/sync/'.length).replace(/\/$/, '');
    req.query = Object.fromEntries(url.searchParams.entries());
    return sync.handle(req, res, action);
  }
  if (url.pathname.startsWith('/api/chat/')) {
    const action = url.pathname.slice('/api/chat/'.length).replace(/\/$/, '');
    req.query = Object.fromEntries(url.searchParams.entries());
    return chat.handle(req, res, action);
  }
  if (url.pathname.startsWith('/product-media/')) {
    return serveLocalMedia(req, res, url.pathname);
  }

  const file = safeFile(url.pathname);
  if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Not found');
    return;
  }
  const ext = path.extname(file).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, '0.0.0.0', () => {
  const mode = chat.chatConfigured()
    ? (process.env.CHAT_LOCAL_STORE === '1' && !process.env.SUPABASE_SERVICE_ROLE_KEY ? 'local test store' : 'Supabase')
    : 'not configured (email and WhatsApp fallback)';
  console.log('Betta Kaii dev server on http://127.0.0.1:' + PORT);
  console.log('Alibaba site: http://127.0.0.1:' + PORT + '/alibaba/');
  console.log('Chat storage: ' + mode);
});
