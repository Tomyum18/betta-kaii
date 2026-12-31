'use strict';

const fs = require('fs');
const path = require('path');
const chat = require('./chat');

const PUBLIC_STATUSES = ['Live', 'Reserved'];
const ALL_STATUSES = ['Live', 'Reserved', 'Sold', 'Hidden'];
const CODE_RE = /^BK-(PK|HM|DTH|RT|VT|DTV|FT|CT|KC|RE|DEP|DE|WT|AL|GH)-\d{3}$/;

function env(name) {
  return String(process.env[name] || '').trim();
}

function supabaseUrl() {
  return env('SUPABASE_URL').replace(/\/$/, '');
}

function serviceKey() {
  return env('SUPABASE_SERVICE_ROLE_KEY');
}

function localStoreEnabled() {
  return env('CHAT_LOCAL_STORE') === '1' && !serviceKey();
}

function dataDir() {
  return path.join(process.cwd(), '.data');
}

function productsFile() {
  return path.join(dataDir(), 'products.json');
}

function mediaDir() {
  return path.join(dataDir(), 'product-media');
}

function publicMediaUrl(objectPath) {
  if (!objectPath) return '';
  const clean = String(objectPath).replace(/^\/+/, '');
  if (/^https?:\/\//i.test(clean)) return clean;
  if (localStoreEnabled()) return '/product-media/' + clean.split('/').map(encodeURIComponent).join('/');
  if (!supabaseUrl()) return '';
  return supabaseUrl() + '/storage/v1/object/public/product-media/' + clean.split('/').map(encodeURIComponent).join('/');
}

function normalizeStatus(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'available' || raw === 'live') return 'Live';
  if (raw === 'reserved') return 'Reserved';
  if (raw === 'sold') return 'Sold';
  if (raw === 'hidden') return 'Hidden';
  return '';
}

function isPublicStatus(status) {
  return PUBLIC_STATUSES.includes(normalizeStatus(status) || status);
}

function isOrderableStatus(status) {
  return (normalizeStatus(status) || status) === 'Live';
}

function normalizeGender(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'male') return 'Male';
  if (raw === 'female') return 'Female';
  if (raw === 'pair') return 'Pair';
  return '';
}

function normalizeSize(value) {
  const raw = String(value || '').trim().toUpperCase();
  return ['S', 'M', 'L', 'XL'].includes(raw) ? raw : '';
}

function fallbackName(row) {
  const name = String(row.name || '').trim();
  if (name) return name;
  const tail = String(row.tail_type || row.tailType || row.category || '').trim();
  const code = String(row.code || '').trim();
  return (tail ? tail + ' ' : '') + code;
}

function parseMedia(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }
  return [];
}

function mediaFromRow(row) {
  const items = parseMedia(row.media).map((item) => ({
    type: item && item.type === 'photo' ? 'photo' : 'video',
    path: String((item && item.path) || ''),
    poster: String((item && (item.poster || item.posterPath)) || ''),
    sourceFileId: String((item && (item.sourceFileId || item.driveFileId)) || '')
  })).filter((item) => item.path);
  if (items.length) return items;
  if (row.video_path) {
    return [{
      type: 'video',
      path: row.video_path,
      poster: row.poster_path || '',
      sourceFileId: ''
    }];
  }
  if (row.poster_path) {
    return [{
      type: 'photo',
      path: row.poster_path,
      poster: row.poster_path,
      sourceFileId: ''
    }];
  }
  return [];
}

function publicMedia(items, includeInternal) {
  return items.map((item) => {
    const out = {
      type: item.type,
      path: item.path,
      poster: item.poster || '',
      url: publicMediaUrl(item.path),
      posterUrl: publicMediaUrl(item.poster || (item.type === 'photo' ? item.path : ''))
    };
    if (includeInternal) out.sourceFileId = item.sourceFileId || '';
    return out;
  });
}

function firstMedia(items) {
  return items[0] || null;
}

function displayProduct(row, options) {
  const opts = options || {};
  const status = normalizeStatus(row.status) || 'Live';
  const media = publicMedia(mediaFromRow(row), !!opts.internal);
  const first = firstMedia(media);
  const video = media.find((item) => item.type === 'video') || null;
  const posterUrl = (first && (first.posterUrl || (first.type === 'photo' ? first.url : ''))) || publicMediaUrl(row.poster_path);
  const videoUrl = (first && first.type === 'video' ? first.url : '') || (video ? video.url : '') || publicMediaUrl(row.video_path);
  const price = row.price == null || row.price === '' ? null : Number(row.price);
  const gender = normalizeGender(row.gender || row.sex);
  const size = normalizeSize(row.size);
  const tailType = String(row.tail_type || row.tailType || row.category || '');
  const stock = status === 'Live' ? Math.max(0, Number(row.stock == null ? 1 : row.stock)) : 0;
  return {
    id: row.code,
    code: row.code,
    sku: row.sku || row.code,
    name: fallbackName(row),
    price: Number.isFinite(price) ? price : null,
    priceOnRequest: !Number.isFinite(price),
    status,
    category: tailType,
    tailType,
    listingMonth: row.listing_month || row.listingMonth || '',
    stock,
    grade: row.grade || '',
    description: row.description || '',
    sex: gender,
    gender,
    age: row.age == null || row.age === '' ? null : Number(row.age),
    size,
    imgKey: row.img_key || row.imgKey || '',
    media,
    videoUrl,
    posterUrl,
    videoPath: (video && video.path) || row.video_path || '',
    posterPath: (first && (first.poster || first.path)) || row.poster_path || '',
    sortOrder: Number(row.sort_order || row.sortOrder || 0),
    active: isPublicStatus(status),
    featured: true,
    order: Number(row.sort_order || row.sortOrder || 0),
    orderable: isOrderableStatus(status)
  };
}

function adminProduct(row) {
  const item = displayProduct(row, { internal: true });
  item.active = true;
  return Object.assign(item, {
    importedDriveIds: parseMedia(row.imported_drive_ids || row.importedDriveIds),
    notes: row.notes || row.description || '',
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  });
}

function seedLocalProducts() {
  return [
    localRow('BK-CT-001', 'Crowntail Royal Blue', 45, 'Live', 'Crowntail', 4, 'Male', 'M', 0),
    localRow('BK-DE-002', 'Dumbo Ear Lavender Pink', 55, 'Live', 'Dumbo Ear Halfmoon', 3, 'Female', 'M', 1),
    localRow('BK-GH-003', 'Giant Copper Candy HMPK', 85, 'Live', 'Plakat', 2, 'Male', 'XL', 2),
    localRow('BK-HM-004', 'Halfmoon Red Teal', 60, 'Live', 'Halfmoon', 5, 'Male', 'L', 3),
    localRow('BK-PK-005', 'Plakat Koi Galaxy', 50, 'Live', 'Plakat', 1, 'Male', 'M', 4),
    localRow('BK-WT-006', 'Wild Type Betta Mahachaiensis', 40, 'Sold', 'Wild Betta', 0, 'Female', 'S', 5)
  ];
}

function localRow(code, name, price, status, category, stock, sex, size, sort) {
  return {
    code,
    sku: code,
    name,
    price,
    status,
    category,
    tail_type: category,
    stock,
    grade: code === 'BK-WT-006' ? 'Wild' : 'Show Grade',
    description: '',
    sex,
    gender: sex,
    size,
    img_key: '',
    video_path: null,
    poster_path: null,
    media: [],
    imported_drive_ids: [],
    listing_month: '',
    sort_order: sort
  };
}

function readLocalProducts() {
  fs.mkdirSync(dataDir(), { recursive: true });
  const file = productsFile();
  if (!fs.existsSync(file)) {
    const seed = seedLocalProducts();
    fs.writeFileSync(file, JSON.stringify(seed, null, 2));
    return seed;
  }
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(rows) ? rows : [];
}

function writeLocalProducts(rows) {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(productsFile(), JSON.stringify(rows, null, 2));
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
    const err = new Error((data && (data.message || data.error)) || 'Products could not be loaded.');
    err.status = res.status === 404 ? 503 : 502;
    err.detail = data;
    throw err;
  }
  return data;
}

const SELECT_FIELDS = [
  'code', 'sku', 'name', 'price', 'status', 'category', 'tail_type', 'listing_month',
  'stock', 'grade', 'description', 'sex', 'gender', 'age', 'size', 'img_key',
  'video_path', 'poster_path', 'media', 'imported_drive_ids', 'sort_order',
  'created_at', 'updated_at'
].join(',');

async function listRows(filter) {
  if (localStoreEnabled()) return readLocalProducts();
  if (!supabaseUrl() || !serviceKey()) {
    const err = new Error('Product storage is not configured.');
    err.status = 503;
    throw err;
  }
  const query = '/rest/v1/products?select=' + SELECT_FIELDS + (filter ? '&' + filter : '') + '&order=sort_order.asc,code.asc';
  const data = await sb(query, { headers: { Accept: 'application/json' } });
  return Array.isArray(data) ? data : [];
}

async function listPublicProducts() {
  if (localStoreEnabled()) {
    return readLocalProducts()
      .filter((row) => isPublicStatus(row.status))
      .map(displayProduct);
  }
  if (!supabaseUrl() || !serviceKey()) {
    const fixture = productsFile();
    if (fs.existsSync(fixture)) {
      const rows = JSON.parse(fs.readFileSync(fixture, 'utf8'));
      return (Array.isArray(rows) ? rows : [])
        .filter((row) => isPublicStatus(row.status))
        .map((row) => {
          const item = displayProduct(row);
          if (row.videoUrl) item.videoUrl = row.videoUrl;
          if (row.posterUrl) item.posterUrl = row.posterUrl;
          return item;
        });
    }
  }
  const rows = await listRows('status=in.(Live,Reserved)');
  return rows.filter((row) => isPublicStatus(row.status)).map(displayProduct);
}

async function listAllProducts() {
  const rows = await listRows('');
  return rows.map(adminProduct);
}

async function getProduct(code) {
  if (localStoreEnabled()) {
    return readLocalProducts().find((row) => row.code === code) || null;
  }
  const rows = await listRows('code=eq.' + encodeURIComponent(code));
  return rows[0] || null;
}

async function handle(req, res) {
  chat.applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'GET') {
    return send(res, 405, { error: 'Method not allowed' });
  }
  try {
    const products = await listPublicProducts();
    send(res, 200, { products, source: products.length ? 'catalogue' : 'empty' });
  } catch (err) {
    send(res, err.status || 500, {
      products: [],
      source: 'unavailable',
      error: 'Products are not available from the catalogue yet.'
    });
  }
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

module.exports = {
  handle,
  listPublicProducts,
  listAllProducts,
  getProduct,
  displayProduct,
  adminProduct,
  publicMediaUrl,
  normalizeStatus,
  normalizeGender,
  normalizeSize,
  fallbackName,
  mediaFromRow,
  isPublicStatus,
  isOrderableStatus,
  localStoreEnabled,
  readLocalProducts,
  writeLocalProducts,
  mediaDir,
  dataDir,
  sb,
  supabaseUrl,
  serviceKey,
  CODE_RE,
  ALL_STATUSES,
  PUBLIC_STATUSES
};
