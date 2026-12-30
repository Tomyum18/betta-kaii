'use strict';

const chat = require('./chat');

function env(name) {
  return String(process.env[name] || '').trim();
}

function supabaseUrl() {
  return env('SUPABASE_URL').replace(/\/$/, '');
}

function serviceKey() {
  return env('SUPABASE_SERVICE_ROLE_KEY');
}

function publicMediaUrl(objectPath) {
  if (!objectPath) return '';
  const clean = String(objectPath).replace(/^\/+/, '');
  if (/^https?:\/\//i.test(clean)) return clean;
  if (!supabaseUrl()) return '';
  return supabaseUrl() + '/storage/v1/object/public/product-media/' + clean.split('/').map(encodeURIComponent).join('/');
}

function displayProduct(row) {
  const status = row.status === 'Sold' ? 'Sold' : 'Live';
  const stock = status === 'Sold' ? 0 : Math.max(0, Number(row.stock || 0));
  return {
    id: row.code,
    code: row.code,
    sku: row.sku || row.code,
    name: row.name,
    price: Number(row.price || 0),
    status,
    category: row.category || '',
    stock,
    grade: row.grade || '',
    description: row.description || '',
    sex: row.sex || '',
    age: row.age == null ? null : Number(row.age),
    size: row.size || '',
    imgKey: row.img_key || '',
    videoUrl: publicMediaUrl(row.video_path),
    posterUrl: publicMediaUrl(row.poster_path),
    videoPath: row.video_path || '',
    posterPath: row.poster_path || '',
    sortOrder: Number(row.sort_order || 0),
    active: true,
    featured: true,
    order: Number(row.sort_order || 0)
  };
}

async function listPublicProducts() {
  if (env('CHAT_LOCAL_STORE') === '1' && !serviceKey()) {
    const fs = require('fs');
    const path = require('path');
    const fixture = path.join(process.cwd(), '.data', 'products.json');
    if (fs.existsSync(fixture)) {
      const rows = JSON.parse(fs.readFileSync(fixture, 'utf8'));
      return (Array.isArray(rows) ? rows : []).map((row) => {
        const item = displayProduct(row);
        if (row.videoUrl) item.videoUrl = row.videoUrl;
        if (row.posterUrl) item.posterUrl = row.posterUrl;
        return item;
      });
    }
  }
  if (!supabaseUrl() || !serviceKey()) {
    const err = new Error('Product storage is not configured.');
    err.status = 503;
    throw err;
  }
  const url = supabaseUrl() + '/rest/v1/products?status=in.(Live,Sold)&select=code,sku,name,price,status,category,stock,grade,description,sex,age,size,img_key,video_path,poster_path,sort_order&order=sort_order.asc,code.asc';
  const res = await fetch(url, {
    headers: {
      apikey: serviceKey(),
      Authorization: 'Bearer ' + serviceKey(),
      Accept: 'application/json'
    }
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); }
    catch (e) { data = text; }
  }
  if (!res.ok) {
    const err = new Error('Products could not be loaded.');
    err.status = res.status === 404 ? 503 : 502;
    err.detail = data;
    throw err;
  }
  return (Array.isArray(data) ? data : []).map(displayProduct);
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
  displayProduct,
  publicMediaUrl
};
