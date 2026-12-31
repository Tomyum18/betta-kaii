'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const chat = require('./chat');
const products = require('./products');

const MAX_JSON_BYTES = 256 * 1024;
const MAX_VIDEO_BYTES = 10 * 1024 * 1024;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 60;
const ALLOWED_EXT = {
  '.mp4': { mime: 'video/mp4', kind: 'video', max: MAX_VIDEO_BYTES },
  '.jpg': { mime: 'image/jpeg', kind: 'photo', max: MAX_PHOTO_BYTES },
  '.jpeg': { mime: 'image/jpeg', kind: 'photo', max: MAX_PHOTO_BYTES },
  '.webp': { mime: 'image/webp', kind: 'photo', max: MAX_PHOTO_BYTES }
};

const hits = new Map();

function env(name) {
  return String(process.env[name] || '').trim();
}

function syncToken() {
  return env('SYNC_TOKEN');
}

function timingSafeEqualString(a, b) {
  const left = crypto.createHash('sha256').update(String(a || '')).digest();
  const right = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(left, right) && String(a || '').length === String(b || '').length;
}

function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || String(req.socket && req.socket.remoteAddress || 'unknown');
}

function rateLimit(req) {
  const ip = clientIp(req);
  const now = Date.now();
  const row = hits.get(ip) || { start: now, count: 0 };
  if (now - row.start > RATE_WINDOW_MS) {
    row.start = now;
    row.count = 0;
  }
  row.count += 1;
  hits.set(ip, row);
  if (row.count > RATE_MAX) {
    const err = new Error('Too many sync requests. Try again in a minute.');
    err.status = 429;
    throw err;
  }
}

function requireSyncAuth(req) {
  const expected = syncToken();
  if (!expected) {
    const err = new Error('Sync is not configured.');
    err.status = 503;
    throw err;
  }
  const header = String(req.headers.authorization || '');
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!token || !timingSafeEqualString(token, expected)) {
    const err = new Error('Unauthorized.');
    err.status = 401;
    throw err;
  }
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function readBody(req, limit) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  if (typeof req.body === 'string') {
    try { return Promise.resolve(JSON.parse(req.body || '{}')); }
    catch (e) { return Promise.reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > (limit || MAX_JSON_BYTES)) {
        reject(Object.assign(new Error('Request is too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function validCode(code) {
  return products.CODE_RE.test(String(code || '').trim());
}

function safeFileName(name) {
  const base = path.basename(String(name || '')).replace(/[^A-Za-z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..') return '';
  return base;
}

function extInfo(fileName) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  return ALLOWED_EXT[ext] || null;
}

function objectPathFor(code, fileName) {
  return code + '/' + fileName;
}

function assertObjectPath(code, objectPath) {
  const clean = String(objectPath || '').replace(/^\/+/, '');
  if (!clean.startsWith(code + '/')) {
    const err = new Error('Object path must stay under the fish code.');
    err.status = 400;
    throw err;
  }
  if (clean.includes('..') || clean.includes('\\')) {
    const err = new Error('Invalid object path.');
    err.status = 400;
    throw err;
  }
  return clean;
}

async function createSignedUpload(objectPath, mime) {
  if (products.localStoreEnabled()) {
    return {
      uploadUrl: '/api/sync/local-upload?path=' + encodeURIComponent(objectPath),
      token: '',
      method: 'PUT',
      headers: { 'Content-Type': mime }
    };
  }
  const res = await fetch(products.supabaseUrl() + '/storage/v1/object/upload/sign/product-media/' + objectPath, {
    method: 'POST',
    headers: {
      apikey: products.serviceKey(),
      Authorization: 'Bearer ' + products.serviceKey(),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({})
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error('The upload link could not be created.');
    err.status = 502;
    throw err;
  }
  const signedPath = data.url || data.signedUrl || data.signedURL || '';
  const token = data.token || '';
  const uploadUrl = signedPath
    ? (signedPath.indexOf('http') === 0 ? signedPath : products.supabaseUrl() + '/storage/v1' + (signedPath.startsWith('/') ? signedPath : '/' + signedPath))
    : (products.supabaseUrl() + '/storage/v1/object/upload/sign/product-media/' + objectPath + '?token=' + encodeURIComponent(token));
  return { uploadUrl, token, method: 'PUT', headers: { 'Content-Type': mime } };
}

function mergeDriveIds(existing, extra) {
  const set = new Set((Array.isArray(existing) ? existing : []).map(String).filter(Boolean));
  (Array.isArray(extra) ? extra : []).forEach((id) => {
    if (id) set.add(String(id));
  });
  return Array.from(set);
}

function normalizeMediaItem(item) {
  if (!item || typeof item !== 'object') return null;
  const type = item.type === 'photo' ? 'photo' : (item.type === 'video' ? 'video' : '');
  const mediaPath = String(item.path || '').replace(/^\/+/, '');
  if (!type || !mediaPath) return null;
  return {
    type,
    path: mediaPath,
    poster: String(item.poster || (type === 'photo' ? mediaPath : '')),
    sourceFileId: String(item.sourceFileId || item.driveFileId || '')
  };
}

function applyMediaPatch(current, body) {
  const existing = products.mediaFromRow(current || {});
  if (body.media == null && body.mediaMode == null && body.appendMedia == null && body.replaceMedia == null) {
    return { media: existing, changed: false };
  }
  const mode = String(body.mediaMode || (body.replaceMedia ? 'replace' : 'append')).toLowerCase();
  const incoming = (body.replaceMedia || body.appendMedia || body.media || []).map(normalizeMediaItem).filter(Boolean);
  if (mode === 'replace') {
    if (!incoming.length && body.allowEmptyMedia !== true) {
      const err = new Error('Refusing to replace media with an empty list. Pass allowEmptyMedia true to clear media.');
      err.status = 400;
      throw err;
    }
    return { media: incoming, changed: true };
  }
  const next = existing.slice();
  incoming.forEach((item) => {
    const idx = next.findIndex((row) => (item.sourceFileId && row.sourceFileId === item.sourceFileId) || row.path === item.path);
    if (idx >= 0) next[idx] = item;
    else next.push(item);
  });
  return { media: next, changed: true };
}

function firstPaths(media) {
  const first = media[0] || null;
  if (!first) return { video_path: null, poster_path: null };
  if (first.type === 'video') return { video_path: first.path, poster_path: first.poster || null };
  return { video_path: null, poster_path: first.path };
}

function pickProvided(body) {
  const patch = {};
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
  if (has('name')) patch.name = String(body.name || '').trim();
  if (has('price')) {
    if (body.price == null || body.price === '') patch.price = null;
    else {
      const n = Number(body.price);
      if (!Number.isFinite(n) || n < 0) {
        const err = new Error('Price must be a number or null.');
        err.status = 400;
        throw err;
      }
      patch.price = n;
    }
  }
  if (has('status')) {
    const status = products.normalizeStatus(body.status);
    if (!status) {
      const err = new Error('Status must be Available, Live, Reserved, Sold, or Hidden.');
      err.status = 400;
      throw err;
    }
    patch.status = status;
  }
  if (has('tailType') || has('tail_type') || has('category')) {
    const tail = String(body.tailType || body.tail_type || body.category || '').trim();
    patch.tail_type = tail;
    patch.category = tail;
  }
  if (has('listingMonth') || has('listing_month')) {
    const month = String(body.listingMonth || body.listing_month || '').trim();
    if (month && !/^\d{4}-\d{2}$/.test(month)) {
      const err = new Error('listingMonth must be YYYY-MM.');
      err.status = 400;
      throw err;
    }
    patch.listing_month = month;
  }
  if (has('size')) patch.size = products.normalizeSize(body.size);
  if (has('gender') || has('sex')) {
    const gender = products.normalizeGender(body.gender || body.sex);
    if ((body.gender || body.sex) && !gender) {
      const err = new Error('Gender must be Male, Female, Pair, or blank.');
      err.status = 400;
      throw err;
    }
    patch.gender = gender;
    patch.sex = gender;
  }
  if (has('stock')) patch.stock = Math.max(0, Number(body.stock) || 0);
  if (has('grade')) patch.grade = String(body.grade || '');
  if (has('description') || has('notes')) patch.description = String(body.description || body.notes || '');
  if (has('sortOrder') || has('sort_order')) patch.sort_order = Number(body.sortOrder || body.sort_order) || 0;
  if (has('sku')) patch.sku = String(body.sku || '').trim();
  return patch;
}

async function saveProduct(code, patch, existing) {
  if (products.localStoreEnabled()) {
    const rows = products.readLocalProducts();
    const idx = rows.findIndex((row) => row.code === code);
    if (idx >= 0) rows[idx] = Object.assign({}, rows[idx], patch, { code });
    else rows.push(Object.assign({
      code,
      sku: code,
      name: '',
      price: null,
      status: 'Live',
      category: '',
      tail_type: '',
      stock: 1,
      media: [],
      imported_drive_ids: [],
      sort_order: rows.length
    }, patch, { code }));
    products.writeLocalProducts(rows);
    return products.getProduct(code);
  }
  if (existing) {
    await products.sb('/rest/v1/products?code=eq.' + encodeURIComponent(code), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(patch)
    });
  } else {
    await products.sb('/rest/v1/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(Object.assign({
        code,
        sku: patch.sku || code,
        name: patch.name || code,
        price: Object.prototype.hasOwnProperty.call(patch, 'price') ? patch.price : null,
        status: patch.status || 'Live',
        stock: patch.stock == null ? 1 : patch.stock,
        media: patch.media || [],
        imported_drive_ids: patch.imported_drive_ids || []
      }, patch, { code }))
    });
  }
  return products.getProduct(code);
}

async function handleUploadUrl(req, res) {
  const body = await readBody(req);
  const code = String(body.code || '').trim();
  const fileName = safeFileName(body.fileName || body.filename || '');
  if (!validCode(code)) return send(res, 400, { error: 'Invalid fish code.' });
  const info = extInfo(fileName);
  if (!info) return send(res, 400, { error: 'File extension must be mp4, jpg, jpeg, or webp.' });
  const size = Number(body.size || body.bytes || 0);
  if (!Number.isFinite(size) || size <= 0) return send(res, 400, { error: 'File size is required.' });
  if (size > info.max) return send(res, 400, { error: 'File is larger than the allowed size.' });
  const objectPath = objectPathFor(code, fileName);
  const signed = await createSignedUpload(objectPath, info.mime);
  send(res, 200, {
    code,
    path: objectPath,
    mime: info.mime,
    kind: info.kind,
    maxBytes: info.max,
    uploadUrl: signed.uploadUrl,
    method: signed.method,
    token: signed.token,
    headers: signed.headers
  });
}

async function handleUpsert(req, res) {
  const body = await readBody(req);
  const code = String(body.code || '').trim();
  if (!validCode(code)) return send(res, 400, { error: 'Invalid fish code.' });
  const existing = await products.getProduct(code);
  const patch = pickProvided(body);
  const mediaPatch = applyMediaPatch(existing, body);
  if (mediaPatch.changed) {
    patch.media = mediaPatch.media;
    Object.assign(patch, firstPaths(mediaPatch.media));
    patch.imported_drive_ids = mergeDriveIds(
      existing && (existing.imported_drive_ids || existing.importedDriveIds),
      mediaPatch.media.map((item) => item.sourceFileId).concat(body.importedDriveIds || body.driveFileIds || [])
    );
  } else if (body.importedDriveIds || body.driveFileIds) {
    patch.imported_drive_ids = mergeDriveIds(
      existing && (existing.imported_drive_ids || existing.importedDriveIds),
      body.importedDriveIds || body.driveFileIds
    );
  }
  if (!existing) {
    if (!patch.status) patch.status = 'Live';
    if (!Object.prototype.hasOwnProperty.call(patch, 'price')) patch.price = null;
    if (patch.stock == null) patch.stock = patch.status === 'Live' ? 1 : 0;
  }
  const tail = patch.tail_type || (existing && (existing.tail_type || existing.category)) || '';
  if (!existing || Object.prototype.hasOwnProperty.call(body, 'name')) {
    const name = Object.prototype.hasOwnProperty.call(patch, 'name') ? patch.name : (existing && existing.name) || '';
    patch.name = products.fallbackName({ name, tail_type: tail, category: tail, code });
  }
  if (patch.status === 'Sold' || patch.status === 'Hidden' || patch.status === 'Reserved') {
    if (!Object.prototype.hasOwnProperty.call(body, 'stock')) patch.stock = 0;
  }
  const saved = await saveProduct(code, patch, existing);
  send(res, 200, { ok: true, product: products.adminProduct(saved) });
}

async function handleStatus(req, res) {
  const body = await readBody(req);
  const code = String(body.code || '').trim();
  const status = products.normalizeStatus(body.status);
  if (!validCode(code)) return send(res, 400, { error: 'Invalid fish code.' });
  if (!status) return send(res, 400, { error: 'Status must be Available, Live, Reserved, Sold, or Hidden.' });
  const existing = await products.getProduct(code);
  if (!existing) return send(res, 404, { error: 'Product not found.' });
  const patch = { status, stock: status === 'Live' ? Math.max(1, Number(existing.stock || 1)) : 0 };
  const saved = await saveProduct(code, patch, existing);
  send(res, 200, { ok: true, product: products.adminProduct(saved) });
}

async function handleRemoveMedia(req, res) {
  const body = await readBody(req);
  const code = String(body.code || '').trim();
  if (!validCode(code)) return send(res, 400, { error: 'Invalid fish code.' });
  const existing = await products.getProduct(code);
  if (!existing) return send(res, 404, { error: 'Product not found.' });
  const media = products.mediaFromRow(existing);
  const paths = Array.isArray(body.paths) ? body.paths.map(String) : media.flatMap((item) => [item.path, item.poster].filter(Boolean));
  const unique = Array.from(new Set(paths.map((p) => assertObjectPath(code, p))));
  if (products.localStoreEnabled()) {
    unique.forEach((objectPath) => {
      const full = path.join(products.mediaDir(), objectPath);
      if (full.startsWith(products.mediaDir()) && fs.existsSync(full)) fs.unlinkSync(full);
    });
  } else if (unique.length) {
    const resDel = await fetch(products.supabaseUrl() + '/storage/v1/object/product-media', {
      method: 'DELETE',
      headers: {
        apikey: products.serviceKey(),
        Authorization: 'Bearer ' + products.serviceKey(),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ prefixes: unique })
    });
    if (!resDel.ok) {
      const err = new Error('Media objects could not be removed.');
      err.status = 502;
      throw err;
    }
  }
  let nextMedia = media;
  if (body.clearProductMedia !== false) {
    nextMedia = body.paths
      ? media.filter((item) => !unique.includes(item.path) && !unique.includes(item.poster))
      : [];
  }
  const patch = Object.assign({ media: nextMedia }, firstPaths(nextMedia));
  const saved = await saveProduct(code, patch, existing);
  send(res, 200, { ok: true, removed: unique, product: products.adminProduct(saved) });
}

async function handleList(req, res) {
  const rows = await products.listAllProducts();
  send(res, 200, { products: rows });
}

async function handleLocalUpload(req, res) {
  if (!products.localStoreEnabled()) return send(res, 404, { error: 'Not found' });
  const url = new URL(req.url, 'http://localhost');
  const objectPath = String((req.query && req.query.path) || url.searchParams.get('path') || '');
  const code = objectPath.split('/')[0] || '';
  if (!validCode(code)) return send(res, 400, { error: 'Invalid fish code.' });
  const clean = assertObjectPath(code, objectPath);
  const info = extInfo(clean);
  if (!info) return send(res, 400, { error: 'File extension must be mp4, jpg, jpeg, or webp.' });
  const chunks = [];
  let size = 0;
  await new Promise((resolve, reject) => {
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > info.max) {
        reject(Object.assign(new Error('File is larger than the allowed size.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', resolve);
    req.on('error', reject);
  });
  const dest = path.join(products.mediaDir(), clean);
  if (!dest.startsWith(products.mediaDir())) return send(res, 400, { error: 'Invalid object path.' });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.concat(chunks));
  send(res, 200, { ok: true, path: clean, bytes: size });
}

async function handle(req, res, action) {
  chat.applyCors(req, res);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  try {
    rateLimit(req);
    requireSyncAuth(req);
    if (action === 'upload-url' && req.method === 'POST') return await handleUploadUrl(req, res);
    if (action === 'upsert' && req.method === 'POST') return await handleUpsert(req, res);
    if (action === 'status' && req.method === 'POST') return await handleStatus(req, res);
    if (action === 'remove-media' && req.method === 'POST') return await handleRemoveMedia(req, res);
    if (action === 'products' && req.method === 'GET') return await handleList(req, res);
    if (action === 'local-upload' && (req.method === 'PUT' || req.method === 'POST')) return await handleLocalUpload(req, res);
    return send(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    send(res, err.status || 500, { error: err.message || 'Sync request failed.' });
  }
}

module.exports = {
  handle,
  requireSyncAuth,
  timingSafeEqualString,
  validCode
};
