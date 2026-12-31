#!/usr/bin/env node
'use strict';

const fs = require('fs');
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

function usage() {
  console.log(`Usage:
  node scripts/import-products.js --dir ./videos --csv ./products.csv [--dry-run] [--remove-missing]

Reads a local folder of fish videos plus a CSV export of David's sheet.
Compresses each clip to a muted 720p H.264 MP4, extracts a poster JPEG,
uploads both to the public product-media bucket, and upserts public.products.

Required env:
  SUPABASE_URL
  SUPABASE_SERVICE_ROLE_KEY

Flags:
  --dry-run          Show what would change. Do not upload or write.
  --remove-missing   Mark products that are not in the sheet as Sold.
                     Without this flag, missing fish are left unchanged.
`);
}

function parseArgs(argv) {
  const out = { dir: '', csv: '', dryRun: false, removeMissing: false };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--remove-missing') out.removeMissing = true;
    else if (arg === '--dir') out.dir = argv[++i];
    else if (arg === '--csv') out.csv = argv[++i];
    else if (arg === '--help' || arg === '-h') out.help = true;
    else throw new Error('Unknown argument: ' + arg);
  }
  return out;
}

function parseCsv(text) {
  return parseCsvTable(text).rows;
}

function parseCsvTable(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  if (!rows.length) return { headers: [], rows: [] };
  const headers = rows[0].map((h) => String(h || '').trim().toLowerCase().replace(/\s+/g, '_'));
  return {
    headers,
    rows: rows.slice(1).filter((r) => r.some((c) => String(c || '').trim())).map((r) => {
      const obj = {};
      headers.forEach((h, idx) => { obj[h] = String(r[idx] == null ? '' : r[idx]).trim(); });
      return obj;
    })
  };
}

function hasColumn(headers, names) {
  return names.some((name) => headers.includes(name));
}

function sheetValue(row, names) {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(row, name) && row[name] !== '') return row[name];
  }
  return '';
}

function buildProductWrite(row, headers, existing, index) {
  const code = row.code;
  const status = statusOf(row);
  const provided = {
    name: row.name,
    price: Number(row.price),
    status
  };
  if (hasColumn(headers, ['sku']) && row.sku) provided.sku = row.sku;
  if (hasColumn(headers, ['category', 'tail_type'])) {
    const category = sheetValue(row, ['category', 'tail_type']);
    if (category) provided.category = category;
  }
  if (hasColumn(headers, ['stock']) && row.stock !== '') provided.stock = status === 'Sold' ? 0 : Number(row.stock);
  if (hasColumn(headers, ['grade']) && row.grade) provided.grade = row.grade;
  if (hasColumn(headers, ['description']) && row.description) provided.description = row.description;
  if (hasColumn(headers, ['sex']) && row.sex) provided.sex = row.sex;
  if (hasColumn(headers, ['age']) && row.age !== '') provided.age = Number(row.age);
  if (hasColumn(headers, ['size']) && row.size) provided.size = row.size;
  if (hasColumn(headers, ['img_key']) && row.img_key) provided.img_key = row.img_key;
  if (hasColumn(headers, ['sort_order']) && row.sort_order !== '') provided.sort_order = Number(row.sort_order);

  if (existing) {
    return { mode: 'update', code, patch: provided };
  }
  return {
    mode: 'insert',
    code,
    patch: Object.assign({
      code,
      sku: provided.sku || code,
      category: provided.category || null,
      stock: provided.stock != null ? provided.stock : (status === 'Sold' ? 0 : 1),
      grade: provided.grade || null,
      description: provided.description || null,
      sex: provided.sex || null,
      age: provided.age == null ? null : provided.age,
      size: provided.size || null,
      img_key: provided.img_key || null,
      sort_order: provided.sort_order == null ? index : provided.sort_order,
      video_path: null,
      poster_path: null
    }, provided)
  };
}

function env(name) {
  return String(process.env[name] || '').trim();
}

function supabaseUrl() {
  return env('SUPABASE_URL').replace(/\/$/, '');
}

function serviceKey() {
  return env('SUPABASE_SERVICE_ROLE_KEY');
}

async function sb(pathname, options) {
  const res = await fetch(supabaseUrl() + pathname, Object.assign({}, options, {
    headers: Object.assign({
      apikey: serviceKey(),
      Authorization: 'Bearer ' + serviceKey()
    }, (options && options.headers) || {})
  }));
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); }
    catch (e) { data = text; }
  }
  if (!res.ok) {
    const err = new Error((data && (data.message || data.error)) || ('Supabase request failed (' + res.status + ')'));
    err.detail = data;
    throw err;
  }
  return data;
}

async function uploadPublic(objectPath, filePath, mime) {
  const buf = fs.readFileSync(filePath);
  const res = await fetch(supabaseUrl() + '/storage/v1/object/product-media/' + objectPath, {
    method: 'POST',
    headers: {
      apikey: serviceKey(),
      Authorization: 'Bearer ' + serviceKey(),
      'Content-Type': mime,
      'x-upsert': 'true'
    },
    body: buf
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error('Upload failed for ' + objectPath + ': ' + text);
  }
}

function findVideo(dir, fileName, code) {
  const candidates = [];
  if (fileName) candidates.push(fileName);
  ['.mp4', '.mov', '.webm', '.mkv', '.3gp', '.m4v'].forEach((ext) => candidates.push(code + ext));
  for (const name of candidates) {
    const full = path.join(dir, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  }
  return '';
}

function statusOf(row) {
  const raw = String(row.status || '').trim().toLowerCase();
  if (raw === 'sold') return 'Sold';
  if (raw === 'reserved') return 'Reserved';
  if (raw === 'hidden') return 'Hidden';
  return 'Live';
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.dir || !args.csv) {
    usage();
    process.exit(args.help ? 0 : 1);
  }
  const dir = path.resolve(args.dir);
  const csvPath = path.resolve(args.csv);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('Video folder not found: ' + dir);
  if (!fs.existsSync(csvPath)) throw new Error('CSV not found: ' + csvPath);
  if (!args.dryRun && (!supabaseUrl() || !serviceKey())) {
    throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY before importing.');
  }

  const table = parseCsvTable(fs.readFileSync(csvPath, 'utf8'));
  const rows = table.rows;
  const headers = table.headers;
  if (!rows.length) throw new Error('The CSV has no product rows.');

  const existing = (!args.dryRun || (supabaseUrl() && serviceKey()))
    ? await sb('/rest/v1/products?select=code,status,video_path,poster_path', { headers: { Accept: 'application/json' } }).catch(() => [])
    : [];
  const existingByCode = new Map((Array.isArray(existing) ? existing : []).map((r) => [r.code, r]));
  const seen = new Set();
  const workDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'bk-import-'));

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const code = row.code;
    if (!code) throw new Error('Row ' + (i + 2) + ' is missing code.');
    if (!row.name) throw new Error(code + ' is missing name.');
    if (row.price === '' || Number.isNaN(Number(row.price))) throw new Error(code + ' is missing price.');
    seen.add(code);
    const videoFile = findVideo(dir, row.video || row.video_file_name || row.video_filename, code);
    const trimStart = Number(row.trim_start || row.trim || 0) || 0;
    const current = existingByCode.get(code) || null;
    const write = buildProductWrite(row, headers, current, i);
    const status = write.patch.status;

    console.log((args.dryRun ? '[dry-run] ' : '') + code + ' · ' + row.name + ' · ' + status + (videoFile ? ' · ' + path.basename(videoFile) : ' · no video') + (current ? ' · update provided columns' : ' · insert new'));

    if (videoFile) {
      const clipPath = path.join(workDir, code + '.mp4');
      const posterPath = path.join(workDir, code + '.jpg');
      await media.compressProductClip(videoFile, clipPath, { trimStart });
      await media.extractPoster(videoFile, posterPath, { trimStart });
      const clipStat = fs.statSync(clipPath);
      console.log('  clip ' + Math.round(clipStat.size / 1024) + ' KB, poster ' + Math.round(fs.statSync(posterPath).size / 1024) + ' KB');
      write.patch.video_path = code + '/' + code + '.mp4';
      write.patch.poster_path = code + '/' + code + '.jpg';
      if (!args.dryRun) {
        await uploadPublic(write.patch.video_path, clipPath, 'video/mp4');
        await uploadPublic(write.patch.poster_path, posterPath, 'image/jpeg');
      }
    }

    if (!args.dryRun) {
      if (write.mode === 'insert') {
        await sb('/rest/v1/products', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Prefer: 'return=minimal'
          },
          body: JSON.stringify(write.patch)
        });
      } else {
        await sb('/rest/v1/products?code=eq.' + encodeURIComponent(code), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify(write.patch)
        });
      }
    }
  }

  if (args.removeMissing) {
    const missing = (Array.isArray(existing) ? existing : []).filter((r) => !seen.has(r.code));
    for (const row of missing) {
      console.log((args.dryRun ? '[dry-run] ' : '') + 'mark Sold: ' + row.code);
      if (!args.dryRun) {
        await sb('/rest/v1/products?code=eq.' + encodeURIComponent(row.code), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify({ status: 'Sold', stock: 0 })
        });
      }
    }
  } else {
    console.log('Fish not in the sheet were left unchanged. Pass --remove-missing to mark them Sold.');
  }

  console.log(args.dryRun ? 'Dry run finished. Nothing was uploaded.' : 'Import finished.');
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = {
  parseCsvTable,
  buildProductWrite,
  statusOf
};
