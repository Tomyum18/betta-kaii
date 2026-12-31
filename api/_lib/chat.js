'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const BUCKET = 'chat-attachments';
const MAX_FILE_BYTES = 3 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const ALLOWED_MIME = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf'
};
const VIDEO_MIME = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/3gpp': '3gp',
  'video/3gpp2': '3g2',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'video/matroska': 'mkv'
};
const DEFAULT_ORIGINS = [
  'https://tomyum18.github.io',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:4173',
  'http://127.0.0.1:4173'
];

function env(name) {
  return String(process.env[name] || '').trim();
}

function supabaseUrl() {
  return env('SUPABASE_URL').replace(/\/$/, '');
}

function serviceKey() {
  return env('SUPABASE_SERVICE_ROLE_KEY');
}

function dashboardPassword() {
  return env('DASHBOARD_PASSWORD');
}

function initialDashboardPassword() {
  return dashboardPassword() || '123456';
}

function sessionSecret() {
  return env('CHAT_SESSION_SECRET') || dashboardPassword() || serviceKey() || (localStoreEnabled() ? 'local-chat-session' : '');
}

function localStoreEnabled() {
  return env('CHAT_LOCAL_STORE') === '1' && !serviceKey();
}

function chatConfigured() {
  if (localStoreEnabled()) return true;
  return !!(supabaseUrl() && serviceKey());
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return 'scrypt$' + salt + '$' + hash;
}

function verifyPasswordHash(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) return false;
  const hash = crypto.scryptSync(String(password), parts[1], 32).toString('hex');
  return timingSafeEqual(hash, parts[2]);
}

function settingsTableMissing(err) {
  const text = JSON.stringify((err && (err.detail || err.message)) || '');
  return /chat_settings|schema cache|does not exist|PGRST205|42P01/i.test(text);
}

function allowedOrigins() {
  const extra = env('CHAT_ALLOWED_ORIGINS')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set(DEFAULT_ORIGINS.concat(extra));
}

function applyCors(req, res) {
  const origin = String(req.headers.origin || '');
  if (origin && (allowedOrigins().has(origin) || /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Chat-Token');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function send(res, status, body, headers) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (headers) {
    Object.keys(headers).forEach((k) => res.setHeader(k, headers[k]));
  }
  res.end(payload);
}

function readBody(req) {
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
      if (size > 5 * 1024 * 1024) {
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

function bearer(req) {
  const header = String(req.headers.authorization || '');
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return String(req.headers['x-chat-token'] || '').trim();
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function randomToken() {
  return crypto.randomBytes(32).toString('hex');
}

function timingSafeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) {
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

function signStaffToken() {
  const exp = Date.now() + 12 * 60 * 60 * 1000;
  const payload = 'staff.' + exp;
  const sig = crypto.createHmac('sha256', sessionSecret()).update(payload).digest('hex');
  return payload + '.' + sig;
}

function signPlayToken(messageId) {
  const exp = Date.now() + 60 * 60 * 1000;
  const payload = 'play.' + messageId + '.' + exp;
  const sig = crypto.createHmac('sha256', sessionSecret()).update(payload).digest('hex');
  return payload + '.' + sig;
}

function verifyPlayToken(token, messageId) {
  const parts = String(token || '').split('.');
  if (parts.length !== 4 || parts[0] !== 'play') return false;
  if (parts[1] !== String(messageId)) return false;
  const exp = Number(parts[2]);
  if (!exp || exp < Date.now()) return false;
  const payload = parts[0] + '.' + parts[1] + '.' + parts[2];
  const expected = crypto.createHmac('sha256', sessionSecret()).update(payload).digest('hex');
  return timingSafeEqual(parts[3], expected);
}

function verifyStaffToken(token) {
  if (!token || !sessionSecret()) return false;
  const parts = String(token).split('.');
  if (parts.length !== 3 || parts[0] !== 'staff') return false;
  const exp = Number(parts[1]);
  if (!exp || exp < Date.now()) return false;
  const payload = parts[0] + '.' + parts[1];
  const expected = crypto.createHmac('sha256', sessionSecret()).update(payload).digest('hex');
  return timingSafeEqual(parts[2], expected);
}

function cleanText(value, max) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMessage(value) {
  return String(value == null ? '' : value).replace(/\r\n/g, '\n').trim().slice(0, 4000);
}

function parseContact(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  if (value.includes('@')) {
    const email = value.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) return null;
    return { contact: email, contact_kind: 'email' };
  }
  const digits = value.replace(/[^\d+]/g, '');
  const compact = digits.startsWith('+') ? '+' + digits.slice(1).replace(/\D/g, '') : digits.replace(/\D/g, '');
  const numbers = compact.replace(/\D/g, '');
  if (numbers.length < 8 || numbers.length > 16) return null;
  return { contact: compact, contact_kind: 'whatsapp' };
}

function fishSnapshot(input) {
  if (!input || typeof input !== 'object') return null;
  const name = cleanText(input.name, 120);
  const sku = cleanText(input.sku, 80);
  const category = cleanText(input.category, 80);
  const id = cleanText(input.id, 80);
  if (!name && !sku && !id) return null;
  return {
    fish_id: id || null,
    fish_name: name || null,
    fish_sku: sku || null,
    fish_category: category || null
  };
}

function publicConversation(row) {
  return {
    id: row.id,
    customerName: row.customer_name,
    contact: row.contact,
    contactKind: row.contact_kind,
    fish: row.fish_id || row.fish_name ? {
      id: row.fish_id || '',
      name: row.fish_name || '',
      sku: row.fish_sku || '',
      category: row.fish_category || ''
    } : null,
    unread: !!row.unread_for_staff,
    lastMessageAt: row.last_message_at,
    lastMessagePreview: row.last_message_preview || '',
    createdAt: row.created_at
  };
}

function publicMessage(row) {
  return {
    id: row.id,
    sender: row.sender,
    body: row.body || '',
    createdAt: row.created_at,
    attachment: row.attachment_path || row.attachment_original_path ? {
      name: row.attachment_name || row.attachment_original_name || 'attachment',
      mime: row.attachment_mime || row.attachment_original_mime || 'application/octet-stream',
      size: row.attachment_size || 0,
      status: row.attachment_status || (row.attachment_path ? 'ready' : 'pending'),
      originalName: row.attachment_original_name || row.attachment_name || 'attachment'
    } : null
  };
}

function decodeAttachment(input) {
  if (!input || typeof input !== 'object') return null;
  const mime = String(input.mime || '').toLowerCase();
  if (!ALLOWED_MIME[mime]) {
    const err = new Error('Only PDF, JPEG, PNG, WebP, and GIF files can be sent.');
    err.status = 400;
    throw err;
  }
  const raw = String(input.data || '').replace(/^data:[^;]+;base64,/, '');
  let buf;
  try { buf = Buffer.from(raw, 'base64'); }
  catch (e) {
    const err = new Error('The file could not be read.');
    err.status = 400;
    throw err;
  }
  if (!buf.length) {
    const err = new Error('The file is empty.');
    err.status = 400;
    throw err;
  }
  if (buf.length > MAX_FILE_BYTES) {
    const err = new Error('Files must be 3 MB or smaller.');
    err.status = 400;
    throw err;
  }
  const name = cleanText(input.name, 120) || ('attachment.' + ALLOWED_MIME[mime]);
  return { buf, mime, name, size: buf.length, ext: ALLOWED_MIME[mime] };
}

/* ---------- local development store ---------- */

function dataDir() {
  return path.join(process.cwd(), '.data');
}

function storePath() {
  return path.join(dataDir(), 'chat-store.json');
}

function filesDir() {
  return path.join(dataDir(), 'chat-files');
}

function loadLocal() {
  try {
    const store = JSON.parse(fs.readFileSync(storePath(), 'utf8'));
    store.conversations = Array.isArray(store.conversations) ? store.conversations : [];
    store.messages = Array.isArray(store.messages) ? store.messages : [];
    return store;
  } catch (e) {
    return { conversations: [], messages: [] };
  }
}

function saveLocal(store) {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(storePath(), JSON.stringify(store, null, 2));
}

function localId() {
  return crypto.randomUUID();
}

/* ---------- Supabase REST ---------- */

async function sb(pathname, options) {
  const url = supabaseUrl() + pathname;
  const headers = Object.assign({
    apikey: serviceKey(),
    Authorization: 'Bearer ' + serviceKey()
  }, (options && options.headers) || {});
  const res = await fetch(url, Object.assign({}, options, { headers }));
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); }
    catch (e) { data = text; }
  }
  if (!res.ok) {
    const err = new Error((data && (data.message || data.error || data.msg)) || ('Supabase request failed (' + res.status + ')'));
    err.status = res.status === 404 ? 503 : 502;
    err.detail = data;
    throw err;
  }
  return data;
}

async function sbSelect(table, query) {
  return sb('/rest/v1/' + table + '?' + query, {
    headers: { Accept: 'application/json' }
  });
}

async function sbInsert(table, row) {
  const data = await sb('/rest/v1/' + table, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: JSON.stringify(row)
  });
  return Array.isArray(data) ? data[0] : data;
}

async function sbPatch(table, query, row) {
  const data = await sb('/rest/v1/' + table + '?' + query, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: JSON.stringify(row)
  });
  return Array.isArray(data) ? data[0] : data;
}

async function uploadObject(objectPath, buf, mime) {
  if (localStoreEnabled()) {
    const dest = path.join(filesDir(), objectPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
    return;
  }
  const res = await fetch(supabaseUrl() + '/storage/v1/object/' + BUCKET + '/' + objectPath, {
    method: 'POST',
    headers: {
      apikey: serviceKey(),
      Authorization: 'Bearer ' + serviceKey(),
      'Content-Type': mime,
      'x-upsert': 'false'
    },
    body: buf
  });
  if (!res.ok) {
    const text = await res.text();
    const err = new Error('The file could not be stored.');
    err.status = 502;
    err.detail = text;
    throw err;
  }
}

async function downloadObject(objectPath) {
  if (localStoreEnabled()) {
    const dest = path.join(filesDir(), objectPath);
    if (!fs.existsSync(dest)) {
      const err = new Error('File not found');
      err.status = 404;
      throw err;
    }
    return fs.readFileSync(dest);
  }
  const res = await fetch(supabaseUrl() + '/storage/v1/object/' + BUCKET + '/' + objectPath, {
    headers: {
      apikey: serviceKey(),
      Authorization: 'Bearer ' + serviceKey()
    }
  });
  if (!res.ok) {
    const err = new Error('File not found');
    err.status = 404;
    throw err;
  }
  return Buffer.from(await res.arrayBuffer());
}

async function findConversationByToken(token) {
  if (!token) return null;
  const hash = sha256(token);
  if (localStoreEnabled()) {
    return loadLocal().conversations.find((c) => c.customer_token_hash === hash) || null;
  }
  const rows = await sbSelect('chat_conversations', 'customer_token_hash=eq.' + encodeURIComponent(hash) + '&select=*');
  return rows && rows[0] ? rows[0] : null;
}

async function findConversationById(id) {
  if (!id) return null;
  if (localStoreEnabled()) {
    return loadLocal().conversations.find((c) => c.id === id) || null;
  }
  const rows = await sbSelect('chat_conversations', 'id=eq.' + encodeURIComponent(id) + '&select=*');
  return rows && rows[0] ? rows[0] : null;
}

async function listConversations() {
  if (localStoreEnabled()) {
    return loadLocal().conversations.slice().sort((a, b) => String(b.last_message_at || b.created_at).localeCompare(String(a.last_message_at || a.created_at)));
  }
  return sbSelect('chat_conversations', 'select=*&order=last_message_at.desc.nullslast,created_at.desc');
}

async function listMessages(conversationId) {
  if (localStoreEnabled()) {
    return loadLocal().messages
      .filter((m) => m.conversation_id === conversationId)
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  }
  return sbSelect('chat_messages', 'conversation_id=eq.' + encodeURIComponent(conversationId) + '&select=*&order=created_at.asc');
}

async function insertConversation(row) {
  if (localStoreEnabled()) {
    const store = loadLocal();
    const saved = Object.assign({
      id: localId(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      unread_for_staff: false,
      last_message_at: null,
      last_message_preview: null
    }, row);
    store.conversations.push(saved);
    saveLocal(store);
    return saved;
  }
  return sbInsert('chat_conversations', row);
}

async function updateConversation(id, patch) {
  const next = Object.assign({ updated_at: new Date().toISOString() }, patch);
  if (localStoreEnabled()) {
    const store = loadLocal();
    const row = store.conversations.find((c) => c.id === id);
    if (!row) return null;
    Object.assign(row, next);
    saveLocal(store);
    return row;
  }
  return sbPatch('chat_conversations', 'id=eq.' + encodeURIComponent(id), next);
}

async function insertMessage(row) {
  if (localStoreEnabled()) {
    const store = loadLocal();
    if (row.attachment_path) {
      const existing = store.messages.find((m) => m.attachment_path === row.attachment_path || m.attachment_original_path === row.attachment_path);
      if (existing) {
        const err = new Error('duplicate key value violates unique constraint');
        err.status = 409;
        err.detail = { code: '23505' };
        throw err;
      }
    }
    const saved = Object.assign({
      id: localId(),
      created_at: new Date().toISOString()
    }, row);
    store.messages.push(saved);
    saveLocal(store);
    return saved;
  }
  return sbInsert('chat_messages', row);
}

async function findMessage(id) {
  if (localStoreEnabled()) {
    return loadLocal().messages.find((m) => m.id === id) || null;
  }
  const rows = await sbSelect('chat_messages', 'id=eq.' + encodeURIComponent(id) + '&select=*');
  return rows && rows[0] ? rows[0] : null;
}

function previewOf(body, attachment) {
  if (body) return body.slice(0, 140);
  if (attachment) {
    const mime = String(attachment.mime || '');
    if (mime === 'application/pdf') return 'PDF: ' + attachment.name;
    if (mime.indexOf('video/') === 0) return 'Video: ' + attachment.name;
    return 'Picture: ' + attachment.name;
  }
  return '';
}

async function requireCustomer(req) {
  const token = bearer(req);
  const conversation = await findConversationByToken(token);
  if (!conversation) {
    const err = new Error('This browser is not signed in to a chat.');
    err.status = 401;
    throw err;
  }
  return conversation;
}

function requireStaff(req) {
  if (!verifyStaffToken(bearer(req))) {
    const err = new Error('Sign in to open the chat inbox.');
    err.status = 401;
    throw err;
  }
}

async function readStoredPasswordHash() {
  if (localStoreEnabled()) {
    const hash = loadLocal().passwordHash;
    return hash ? String(hash) : '';
  }
  try {
    const rows = await sbSelect('chat_settings', 'id=eq.dashboard&select=password_hash');
    return rows && rows[0] && rows[0].password_hash ? String(rows[0].password_hash) : '';
  } catch (err) {
    if (settingsTableMissing(err)) return '';
    throw err;
  }
}

async function writeStoredPasswordHash(passwordHash) {
  if (localStoreEnabled()) {
    const store = loadLocal();
    store.passwordHash = passwordHash;
    saveLocal(store);
    return;
  }
  try {
    await sb('/rest/v1/chat_settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal'
      },
      body: JSON.stringify({
        id: 'dashboard',
        password_hash: passwordHash,
        updated_at: new Date().toISOString()
      })
    });
  } catch (err) {
    if (settingsTableMissing(err)) {
      const missing = new Error('Run supabase/password.sql before changing the inbox password.');
      missing.status = 503;
      throw missing;
    }
    throw err;
  }
}

async function passwordMatches(password) {
  const stored = await readStoredPasswordHash();
  if (stored) return verifyPasswordHash(password, stored);
  const initial = initialDashboardPassword();
  return !!initial && timingSafeEqual(sha256(password), sha256(initial));
}

function notConfigured(res) {
  send(res, 503, {
    configured: false,
    error: 'Chat storage is not configured. The message was not delivered.'
  });
}

async function handle(req, res, action) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    if (action === 'status') {
      if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
      return send(res, 200, {
        configured: chatConfigured(),
        storage: localStoreEnabled() ? 'local' : (serviceKey() ? 'supabase' : 'none')
      });
    }

    if (!chatConfigured() && action !== 'status') return notConfigured(res);

    if (action === 'session' && req.method === 'POST') {
      const body = await readBody(req);
      const existingToken = bearer(req) || String(body.token || '');
      let conversation = existingToken ? await findConversationByToken(existingToken) : null;
      const fish = fishSnapshot(body.fish);
      if (conversation) {
        if (fish) conversation = await updateConversation(conversation.id, fish);
        return send(res, 200, {
          conversationId: conversation.id,
          token: existingToken,
          customerName: conversation.customer_name,
          contact: conversation.contact,
          contactKind: conversation.contact_kind,
          fish: publicConversation(conversation).fish
        });
      }
      const name = cleanText(body.name, 80);
      const contact = parseContact(body.contact);
      if (!name) return send(res, 400, { error: 'Enter your name before sending a message.' });
      if (!contact) return send(res, 400, { error: 'Enter an email address or a WhatsApp number.' });
      const token = randomToken();
      conversation = await insertConversation(Object.assign({
        customer_token_hash: sha256(token),
        customer_name: name,
        contact: contact.contact,
        contact_kind: contact.contact_kind
      }, fish || {}));
      return send(res, 200, {
        conversationId: conversation.id,
        token,
        customerName: conversation.customer_name,
        contact: conversation.contact,
        contactKind: conversation.contact_kind,
        fish: publicConversation(conversation).fish
      });
    }

    if (action === 'messages' && req.method === 'GET') {
      const conversation = await requireCustomer(req);
      const messages = await listMessages(conversation.id);
      return send(res, 200, {
        conversation: publicConversation(conversation),
        messages: messages.map(publicMessage)
      });
    }

    if (action === 'messages' && req.method === 'POST') {
      const conversation = await requireCustomer(req);
      const body = await readBody(req);
      const text = cleanMessage(body.body);
      const attachment = body.attachment ? decodeAttachment(body.attachment) : null;
      if (!text && !attachment) return send(res, 400, { error: 'Write a message or attach a picture or PDF.' });
      const fish = fishSnapshot(body.fish);
      let attachmentPath = null;
      if (attachment) {
        attachmentPath = conversation.id + '/' + crypto.randomUUID() + '.' + attachment.ext;
        await uploadObject(attachmentPath, attachment.buf, attachment.mime);
      }
      const message = await insertMessage({
        conversation_id: conversation.id,
        sender: 'customer',
        body: text || null,
        attachment_path: attachmentPath,
        attachment_name: attachment ? attachment.name : null,
        attachment_mime: attachment ? attachment.mime : null,
        attachment_size: attachment ? attachment.size : null
      });
      const patch = {
        unread_for_staff: true,
        last_message_at: message.created_at,
        last_message_preview: previewOf(text, attachment)
      };
      if (fish) Object.assign(patch, fish);
      const updated = await updateConversation(conversation.id, patch);
      return send(res, 200, {
        delivered: true,
        message: publicMessage(message),
        conversation: publicConversation(updated || conversation)
      });
    }

    if (action === 'login' && req.method === 'POST') {
      const body = await readBody(req);
      const password = String(body.password || '');
      if (!(await passwordMatches(password))) {
        return send(res, 401, { error: 'That password is not correct.' });
      }
      return send(res, 200, { token: signStaffToken() });
    }

    if (action === 'password' && req.method === 'POST') {
      requireStaff(req);
      const body = await readBody(req);
      const currentPassword = String(body.currentPassword || '');
      const newPassword = String(body.newPassword || '');
      if (!(await passwordMatches(currentPassword))) {
        return send(res, 401, { error: 'The current password is not correct.' });
      }
      if (newPassword.length < 6 || newPassword.length > 120) {
        return send(res, 400, { error: 'The new password must be 6 to 120 characters.' });
      }
      if (newPassword === currentPassword) {
        return send(res, 400, { error: 'Choose a new password that is different from the current one.' });
      }
      await writeStoredPasswordHash(hashPassword(newPassword));
      return send(res, 200, { changed: true });
    }

    if (action === 'inbox' && req.method === 'GET') {
      requireStaff(req);
      const rows = await listConversations();
      const conversations = (rows || []).map(publicConversation);
      return send(res, 200, {
        unread: conversations.filter((c) => c.unread).length,
        conversations
      });
    }

    if (action === 'conversation' && req.method === 'GET') {
      requireStaff(req);
      const id = String((req.query && req.query.id) || '');
      const conversation = await findConversationById(id);
      if (!conversation) return send(res, 404, { error: 'Conversation not found.' });
      const messages = await listMessages(conversation.id);
      return send(res, 200, {
        conversation: publicConversation(conversation),
        messages: messages.map(publicMessage)
      });
    }

    if (action === 'read' && req.method === 'POST') {
      requireStaff(req);
      const body = await readBody(req);
      const conversation = await findConversationById(String(body.id || ''));
      if (!conversation) return send(res, 404, { error: 'Conversation not found.' });
      const updated = await updateConversation(conversation.id, { unread_for_staff: false });
      return send(res, 200, { conversation: publicConversation(updated || conversation) });
    }

    if (action === 'reply' && req.method === 'POST') {
      requireStaff(req);
      const body = await readBody(req);
      const conversation = await findConversationById(String(body.id || ''));
      if (!conversation) return send(res, 404, { error: 'Conversation not found.' });
      const text = cleanMessage(body.body);
      const attachment = body.attachment ? decodeAttachment(body.attachment) : null;
      if (!text && !attachment) return send(res, 400, { error: 'Write a reply or attach a PDF or picture.' });
      let attachmentPath = null;
      if (attachment) {
        attachmentPath = conversation.id + '/' + crypto.randomUUID() + '.' + attachment.ext;
        await uploadObject(attachmentPath, attachment.buf, attachment.mime);
      }
      const message = await insertMessage({
        conversation_id: conversation.id,
        sender: 'staff',
        body: text || null,
        attachment_path: attachmentPath,
        attachment_name: attachment ? attachment.name : null,
        attachment_mime: attachment ? attachment.mime : null,
        attachment_size: attachment ? attachment.size : null
      });
      const updated = await updateConversation(conversation.id, {
        last_message_at: message.created_at,
        last_message_preview: previewOf(text, attachment)
      });
      return send(res, 200, {
        delivered: true,
        message: publicMessage(message),
        conversation: publicConversation(updated || conversation)
      });
    }

    if (action === 'file' && req.method === 'GET') {
      const messageId = String((req.query && req.query.id) || '');
      const message = await findMessage(messageId);
      if (!message || !(message.attachment_path || message.attachment_original_path)) return send(res, 404, { error: 'File not found.' });
      const play = String((req.query && req.query.play) || '');
      const playOk = play && verifyPlayToken(play, message.id);
      const staffOk = playOk || verifyStaffToken(bearer(req));
      if (!staffOk) {
        const conversation = await requireCustomer(req);
        if (conversation.id !== message.conversation_id) {
          return send(res, 403, { error: 'You can only open files from your own chat.' });
        }
      }
      const wantOriginal = String((req.query && req.query.original) || '') === '1' || message.attachment_status === 'failed' || message.attachment_status === 'processing';
      const objectPath = wantOriginal ? (message.attachment_original_path || message.attachment_path) : (message.attachment_path || message.attachment_original_path);
      const mime = String(wantOriginal ? (message.attachment_original_mime || message.attachment_mime) : (message.attachment_mime || ''));
      if (!localStoreEnabled() && (mime.indexOf('video/') === 0 || Number(message.attachment_size || 0) > 4 * 1024 * 1024)) {
        return send(res, 413, { error: 'Open this file with the signed chat link.' });
      }
      const buf = await downloadObject(objectPath);
      res.statusCode = 200;
      res.setHeader('Content-Type', mime || message.attachment_mime || 'application/octet-stream');
      res.setHeader('Content-Disposition', 'inline; filename="' + String(message.attachment_name || 'attachment').replace(/"/g, '') + '"');
      res.setHeader('Cache-Control', 'private, max-age=60');
      res.setHeader('Content-Length', String(buf.length));
      res.end(buf);
      return;
    }

    if (action === 'upload-url' || action === 'complete-upload' || action === 'transcode' || action === 'file-url' || action === 'local-upload') {
      return await require('./chat-uploads').handleUploadAction(req, res, action);
    }

    send(res, 404, { error: 'Unknown chat action.' });
  } catch (err) {
    const status = err.status || 500;
    send(res, status, {
      error: status >= 500 ? 'The chat service could not complete that request. The message was not delivered.' : (err.message || 'Request failed'),
      delivered: false
    });
  }
}

function makeHandler(action) {
  return function handler(req, res) {
    return handle(req, res, action);
  };
}

module.exports = {
  handle,
  makeHandler,
  chatConfigured,
  applyCors,
  send,
  readBody,
  bearer,
  env,
  supabaseUrl,
  serviceKey,
  localStoreEnabled,
  BUCKET,
  MAX_FILE_BYTES,
  MAX_UPLOAD_BYTES,
  ALLOWED_MIME,
  VIDEO_MIME,
  cleanText,
  cleanMessage,
  fishSnapshot,
  publicConversation,
  publicMessage,
  requireCustomer,
  requireStaff,
  findConversationById,
  findMessage,
  insertMessage,
  updateConversation,
  listMessages,
  uploadObject,
  downloadObject,
  filesDir,
  previewOf,
  sessionSecret,
  sha256,
  timingSafeEqual,
  sb,
  sbSelect,
  verifyStaffToken,
  signPlayToken,
  verifyPlayToken
};
