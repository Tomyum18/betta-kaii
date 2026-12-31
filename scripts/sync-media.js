#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const media = require('../api/_lib/media');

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

loadEnvFile(path.join(__dirname, '..', '.env'));

const VIDEO_EXT = new Set(['.mp4', '.mov', '.3gp', '.webm', '.mkv', '.m4v']);
const PHOTO_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif']);
const CODE_RE = /^BK-(PK|HM|DTH|RT|VT|DTV|FT|CT|KC|RE|DEP|DE|WT|AL|GH)-\d{3}$/;

function usage() {
  console.log(`Usage:
  node scripts/sync-media.js --manifest ./manifest.json [--dry-run]

Compresses local fish videos and photos, uploads them through the admin sync API,
and upserts catalogue rows. Prints one JSON result per fish.

Required env:
  SYNC_TOKEN

Optional env:
  SYNC_API_BASE   Default https://betta-kaii.vercel.app
  FFMPEG_PATH

Flags:
  --dry-run       Compress locally and print the plan. Do not upload or write.
  --manifest      JSON file described in PRODUCTS.md
`);
}

function parseArgs(argv) {
  const out = { manifest: '', dryRun: false, help: false };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--manifest') out.manifest = argv[++i];
    else if (arg === '--help' || arg === '-h') out.help = true;
    else throw new Error('Unknown argument: ' + arg);
  }
  return out;
}

function env(name) {
  return String(process.env[name] || '').trim();
}

function apiBase() {
  return (env('SYNC_API_BASE') || 'https://betta-kaii.vercel.app').replace(/\/$/, '');
}

function syncToken() {
  return env('SYNC_TOKEN');
}

function normalizeStatus(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw || raw === 'available' || raw === 'live') return 'Live';
  if (raw === 'reserved') return 'Reserved';
  if (raw === 'sold') return 'Sold';
  if (raw === 'hidden') return 'Hidden';
  return '';
}

function fileKind(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (VIDEO_EXT.has(ext)) return 'video';
  if (PHOTO_EXT.has(ext)) return 'photo';
  return '';
}

async function api(pathname, options) {
  const opts = options || {};
  const headers = Object.assign({
    Authorization: 'Bearer ' + syncToken(),
    Accept: 'application/json'
  }, opts.headers || {});
  const res = await fetch(apiBase() + pathname, Object.assign({}, opts, { headers }));
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); }
    catch (e) { data = { error: text }; }
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || ('Sync API failed (' + res.status + ')'));
    err.status = res.status;
    err.detail = data;
    throw err;
  }
  return data;
}

async function uploadFile(code, filePath, mime) {
  const stat = fs.statSync(filePath);
  const signed = await api('/api/sync/upload-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code,
      fileName: path.basename(filePath),
      size: stat.size
    })
  });
  const buf = fs.readFileSync(filePath);
  const putHeaders = Object.assign({ 'Content-Type': mime }, signed.headers || {});
  const uploadUrl = signed.uploadUrl.indexOf('http') === 0 ? signed.uploadUrl : apiBase() + signed.uploadUrl;
  if (String(signed.uploadUrl).indexOf('/api/sync/local-upload') !== -1) {
    putHeaders.Authorization = 'Bearer ' + syncToken();
  }
  const put = await fetch(uploadUrl, {
    method: signed.method || 'PUT',
    headers: putHeaders,
    body: buf
  });
  if (!put.ok) {
    const text = await put.text();
    throw new Error('Upload failed for ' + signed.path + ': ' + text);
  }
  return signed.path;
}

function knownDriveIds(product) {
  const ids = new Set();
  (product && product.importedDriveIds || []).forEach((id) => { if (id) ids.add(String(id)); });
  (product && product.media || []).forEach((item) => {
    if (item && item.sourceFileId) ids.add(String(item.sourceFileId));
  });
  return ids;
}

async function compressOne(file, workDir, code, index) {
  const kind = fileKind(file.path);
  if (!kind) throw new Error('Unsupported file type: ' + file.path);
  if (!fs.existsSync(file.path)) throw new Error('File not found: ' + file.path);
  const stem = code + '-' + String(index + 1).padStart(2, '0');
  if (kind === 'video') {
    const clipPath = path.join(workDir, stem + '.mp4');
    const posterPath = path.join(workDir, stem + '.jpg');
    await media.compressProductClip(file.path, clipPath, { trimStart: Number(file.trimStart || 0) || 0 });
    await media.extractPoster(file.path, posterPath, { trimStart: Number(file.trimStart || 0) || 0 });
    return {
      kind,
      clipPath,
      posterPath,
      clipName: stem + '.mp4',
      posterName: stem + '.jpg',
      clipMime: 'video/mp4',
      posterMime: 'image/jpeg'
    };
  }
  const photoPath = path.join(workDir, stem + '.jpg');
  await media.compressProductPhoto(file.path, photoPath, { maxPx: 1600 });
  return {
    kind,
    clipPath: photoPath,
    posterPath: photoPath,
    clipName: stem + '.jpg',
    posterName: stem + '.jpg',
    clipMime: 'image/jpeg',
    posterMime: 'image/jpeg'
  };
}

async function syncFish(entry, existingByCode, workDir, dryRun) {
  const code = String(entry.code || '').trim();
  if (!CODE_RE.test(code)) throw new Error('Invalid fish code: ' + code);
  const status = normalizeStatus(entry.status);
  if (!status) throw new Error(code + ' has an invalid status.');
  const existing = existingByCode.get(code) || null;
  const known = knownDriveIds(existing);
  const files = Array.isArray(entry.files) ? entry.files.slice().sort((a, b) => Number(a.order || 0) - Number(b.order || 0)) : [];
  const uploaded = [];
  const skipped = [];
  const mediaItems = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const driveFileId = String(file.driveFileId || file.sourceFileId || '');
    if (driveFileId && known.has(driveFileId)) {
      skipped.push({ path: file.path, driveFileId, reason: 'already imported' });
      const prior = (existing.media || []).find((item) => item.sourceFileId === driveFileId);
      if (prior) mediaItems.push({
        type: prior.type,
        path: prior.path,
        poster: prior.poster || '',
        sourceFileId: driveFileId
      });
      continue;
    }
    const compressed = await compressOne(file, workDir, code, i);
    const clipStat = fs.statSync(compressed.clipPath);
    const posterStat = fs.statSync(compressed.posterPath);
    const planned = {
      type: compressed.kind,
      path: code + '/' + compressed.clipName,
      poster: compressed.kind === 'video' ? code + '/' + compressed.posterName : code + '/' + compressed.clipName,
      sourceFileId: driveFileId,
      bytes: clipStat.size,
      posterBytes: posterStat.size
    };
    if (!dryRun) {
      planned.path = await uploadFile(code, compressed.clipPath, compressed.clipMime);
      if (compressed.kind === 'video') {
        planned.poster = await uploadFile(code, compressed.posterPath, compressed.posterMime);
      } else {
        planned.poster = planned.path;
      }
    }
    uploaded.push(planned.path);
    if (planned.poster && planned.poster !== planned.path) uploaded.push(planned.poster);
    mediaItems.push({
      type: planned.type,
      path: planned.path,
      poster: planned.poster,
      sourceFileId: driveFileId
    });
  }

  const payload = {
    code,
    status,
    tailType: entry.tailType || entry.category || '',
    listingMonth: entry.listingMonth || '',
    size: entry.size || '',
    gender: entry.gender || '',
    price: entry.price == null || entry.price === '' ? null : Number(entry.price)
  };
  if (Object.prototype.hasOwnProperty.call(entry, 'name')) payload.name = entry.name;
  if (mediaItems.length) {
    payload.mediaMode = existing && (existing.media || []).length ? 'append' : 'replace';
    payload.media = mediaItems.filter((item) => item.path);
    payload.importedDriveIds = mediaItems.map((item) => item.sourceFileId).filter(Boolean);
  }

  if (!dryRun) {
    await api('/api/sync/upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (status === 'Sold' || status === 'Hidden' || status === 'Reserved' || status === 'Live') {
      await api('/api/sync/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, status })
      });
    }
  }

  return {
    code,
    ok: true,
    dryRun: !!dryRun,
    status,
    uploaded,
    skipped,
    media: mediaItems
  };
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.manifest) {
    usage();
    process.exit(args.help ? 0 : 1);
  }
  if (!syncToken() && !args.dryRun) throw new Error('Set SYNC_TOKEN before syncing.');
  const manifestPath = path.resolve(args.manifest);
  if (!fs.existsSync(manifestPath)) throw new Error('Manifest not found: ' + manifestPath);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const fish = Array.isArray(manifest.fish) ? manifest.fish : [];
  const statusOnly = Array.isArray(manifest.statusOnly) ? manifest.statusOnly : [];

  let existing = [];
  if (syncToken()) {
    try {
      const listed = await api('/api/sync/products', { method: 'GET' });
      existing = Array.isArray(listed.products) ? listed.products : [];
    } catch (err) {
      if (!args.dryRun) throw err;
    }
  }
  const existingByCode = new Map(existing.map((row) => [row.code, row]));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-sync-'));
  const results = [];

  for (const entry of fish) {
    try {
      const result = await syncFish(entry, existingByCode, workDir, args.dryRun);
      results.push(result);
      console.log(JSON.stringify(result));
    } catch (err) {
      const result = { code: entry && entry.code, ok: false, error: err.message || String(err), uploaded: [] };
      results.push(result);
      console.log(JSON.stringify(result));
    }
  }

  for (const entry of statusOnly) {
    const code = String(entry.code || '').trim();
    try {
      const status = normalizeStatus(entry.status);
      if (!CODE_RE.test(code)) throw new Error('Invalid fish code: ' + code);
      if (!status) throw new Error(code + ' has an invalid status.');
      if (!args.dryRun) {
        await api('/api/sync/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, status })
        });
      }
      const result = { code, ok: true, dryRun: !!args.dryRun, status, uploaded: [], statusOnly: true };
      results.push(result);
      console.log(JSON.stringify(result));
    } catch (err) {
      const result = { code, ok: false, error: err.message || String(err), uploaded: [], statusOnly: true };
      results.push(result);
      console.log(JSON.stringify(result));
    }
  }

  const failed = results.filter((row) => !row.ok).length;
  if (failed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: err.message || String(err) }));
    process.exit(1);
  });
}

module.exports = {
  normalizeStatus,
  fileKind,
  CODE_RE
};
