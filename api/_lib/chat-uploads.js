'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const chat = require('./chat');
const media = require('./media');

const TICKET_TTL_MS = 15 * 60 * 1000;
const SIGNED_READ_SECONDS = 60 * 60;
const TRANSCODE_LOCK_MS = 10 * 60 * 1000;

const EXT_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  qt: 'video/quicktime',
  '3gp': 'video/3gpp',
  '3gpp': 'video/3gpp',
  '3g2': 'video/3gpp2',
  webm: 'video/webm',
  mkv: 'video/x-matroska'
};

const EXT_MIME_ALIASES = {
  jpg: ['image/jpeg', 'image/jpg', 'image/pjpeg'],
  jpeg: ['image/jpeg', 'image/jpg', 'image/pjpeg'],
  png: ['image/png', 'image/x-png'],
  webp: ['image/webp'],
  gif: ['image/gif'],
  pdf: ['application/pdf', 'application/x-pdf'],
  mp4: ['video/mp4', 'video/mpeg4'],
  m4v: ['video/mp4', 'video/x-m4v', 'video/mpeg4'],
  mov: ['video/quicktime', 'video/mov'],
  qt: ['video/quicktime', 'video/mov'],
  '3gp': ['video/3gpp', 'video/3gpp2'],
  '3gpp': ['video/3gpp', 'video/3gpp2'],
  '3g2': ['video/3gpp2', 'video/3gpp'],
  webm: ['video/webm'],
  mkv: ['video/x-matroska', 'video/matroska', 'video/mkv']
};

let localWrite = Promise.resolve();

function withLocalWrite(fn) {
  const run = localWrite.then(fn, fn);
  localWrite = run.then(() => {}, () => {});
  return run;
}

function httpError(message, status) {
  return Object.assign(new Error(message), { status: status || 400 });
}

function fileExt(name) {
  const match = String(name || '').toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return match ? match[1] : '';
}

function normalizeMime(mime, name) {
  const ext = fileExt(name);
  if (EXT_MIME[ext]) return EXT_MIME[ext];
  const value = String(mime || '').toLowerCase().trim();
  if (chat.ALLOWED_MIME[value] || chat.VIDEO_MIME[value]) return value;
  return '';
}

function isVideoMime(mime, name) {
  const value = normalizeMime(mime, name);
  return value.indexOf('video/') === 0;
}

function isAllowedUpload(mime, name) {
  const ext = fileExt(name);
  if (!EXT_MIME[ext]) return false;
  const declared = String(mime || '').toLowerCase().trim();
  if (!declared || declared === 'application/octet-stream') return true;
  return (EXT_MIME_ALIASES[ext] || [EXT_MIME[ext]]).includes(declared);
}

function shortenFileName(name) {
  const raw = String(name || 'attachment').replace(/\s+/g, ' ').trim() || 'attachment';
  const ext = fileExt(raw);
  if (raw.length <= 120) return raw;
  if (!ext) return raw.slice(0, 120);
  const base = raw.slice(0, raw.length - ext.length - 1);
  return base.slice(0, Math.max(1, 120 - ext.length - 1)) + '.' + ext;
}

function uniqueViolation(err) {
  const text = JSON.stringify((err && (err.detail || err.message)) || err || '');
  return /duplicate key|unique constraint|23505|already exists/i.test(text);
}

function signTicket(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', chat.sessionSecret()).update(body).digest('hex');
  return body + '.' + sig;
}

function readTicket(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) throw httpError('That upload link is not valid.', 401);
  const expected = crypto.createHmac('sha256', chat.sessionSecret()).update(parts[0]).digest('hex');
  if (!chat.timingSafeEqual(parts[1], expected)) throw httpError('That upload link is not valid.', 401);
  let payload;
  try { payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); }
  catch (e) { throw httpError('That upload link is not valid.', 401); }
  if (!payload || !payload.exp || payload.exp < Date.now()) throw httpError('That upload link has expired.', 401);
  return payload;
}

function safeObjectPath(conversationId, filename) {
  const id = String(conversationId || '');
  const name = String(filename || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw httpError('Conversation is not valid.', 400);
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw httpError('File path is not valid.', 400);
  return id + '/' + name;
}

function missingColumnError(err) {
  const text = JSON.stringify((err && (err.detail || err.message)) || '');
  return /attachment_status|attachment_original_|attachment_locked_at|chat_upload_tickets|schema cache|PGRST204|42703/i.test(text);
}

async function videoSchemaReady() {
  if (chat.env('CHAT_PRE_MIGRATION') === '1') return false;
  if (chat.localStoreEnabled()) return true;
  try {
    await chat.sbSelect('chat_messages', 'select=attachment_status,attachment_locked_at&limit=1');
    return true;
  } catch (err) {
    if (missingColumnError(err)) return false;
    throw err;
  }
}

async function resolveActor(req, body) {
  const staff = chat.verifyStaffToken(chat.bearer(req));
  if (staff) {
    const conversation = await chat.findConversationById(String((body && body.conversationId) || (req.query && req.query.conversationId) || ''));
    if (!conversation) throw httpError('Conversation not found.', 404);
    return { role: 'staff', conversation };
  }
  const conversation = await chat.requireCustomer(req);
  return { role: 'customer', conversation };
}

async function createSignedUpload(objectPath) {
  if (chat.localStoreEnabled()) {
    return { uploadUrl: '/api/chat/local-upload', token: '', method: 'PUT' };
  }
  const res = await fetch(chat.supabaseUrl() + '/storage/v1/object/upload/sign/' + chat.BUCKET + '/' + objectPath, {
    method: 'POST',
    headers: {
      apikey: chat.serviceKey(),
      Authorization: 'Bearer ' + chat.serviceKey(),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({})
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpError('The upload link could not be created.', 502);
  const signedPath = data.url || data.signedUrl || data.signedURL || '';
  const token = data.token || '';
  const uploadUrl = signedPath
    ? (signedPath.indexOf('http') === 0 ? signedPath : chat.supabaseUrl() + '/storage/v1' + (signedPath.startsWith('/') ? signedPath : '/' + signedPath))
    : (chat.supabaseUrl() + '/storage/v1/object/upload/sign/' + chat.BUCKET + '/' + objectPath + '?token=' + encodeURIComponent(token));
  return { uploadUrl, token, method: 'PUT' };
}

async function createSignedRead(objectPath) {
  if (chat.localStoreEnabled()) return '';
  const res = await fetch(chat.supabaseUrl() + '/storage/v1/object/sign/' + chat.BUCKET + '/' + objectPath, {
    method: 'POST',
    headers: {
      apikey: chat.serviceKey(),
      Authorization: 'Bearer ' + chat.serviceKey(),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ expiresIn: SIGNED_READ_SECONDS })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpError('The file link could not be created.', 502);
  const signed = data.signedURL || data.signedUrl || data.url || '';
  if (!signed) throw httpError('The file link could not be created.', 502);
  return signed.indexOf('http') === 0 ? signed : chat.supabaseUrl() + '/storage/v1' + (signed.startsWith('/') ? signed : '/' + signed);
}

async function readObjectHead(objectPath, length) {
  if (chat.localStoreEnabled()) {
    const dest = path.join(chat.filesDir(), objectPath);
    if (!fs.existsSync(dest)) return null;
    const fd = fs.openSync(dest, 'r');
    const buf = Buffer.alloc(length);
    const read = fs.readSync(fd, buf, 0, length, 0);
    fs.closeSync(fd);
    return { buf: buf.slice(0, read), size: fs.statSync(dest).size };
  }
  const res = await fetch(chat.supabaseUrl() + '/storage/v1/object/' + chat.BUCKET + '/' + objectPath, {
    headers: {
      apikey: chat.serviceKey(),
      Authorization: 'Bearer ' + chat.serviceKey(),
      Range: 'bytes=0-' + (length - 1)
    }
  });
  if (!res.ok && res.status !== 206) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  const size = Number(res.headers.get('content-range') && String(res.headers.get('content-range')).split('/')[1]) || Number(res.headers.get('content-length') || buf.length);
  return { buf, size };
}

async function deleteObject(objectPath) {
  if (chat.localStoreEnabled()) {
    const dest = path.join(chat.filesDir(), objectPath);
    try { fs.unlinkSync(dest); } catch (e) {}
    return;
  }
  await fetch(chat.supabaseUrl() + '/storage/v1/object/' + chat.BUCKET + '/' + objectPath, {
    method: 'DELETE',
    headers: {
      apikey: chat.serviceKey(),
      Authorization: 'Bearer ' + chat.serviceKey()
    }
  });
}

function magicMatches(mime, buf) {
  if (!buf || !buf.length) return false;
  if (mime === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mime === 'image/png') return buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === 'image/gif') return buf.slice(0, 6).toString('ascii') === 'GIF87a' || buf.slice(0, 6).toString('ascii') === 'GIF89a';
  if (mime === 'image/webp') return buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  if (mime === 'application/pdf') return buf.slice(0, 4).toString('ascii') === '%PDF';
  if (mime === 'video/webm' || mime === 'video/x-matroska') return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  if (mime.indexOf('video/') === 0) return buf.length >= 8 && buf.slice(4, 8).toString('ascii') === 'ftyp';
  return false;
}

async function findMessageByPath(objectPath) {
  if (!objectPath) return null;
  if (chat.localStoreEnabled()) {
    const store = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.data', 'chat-store.json'), 'utf8'));
    return (store.messages || []).find((m) => m.attachment_path === objectPath || m.attachment_original_path === objectPath) || null;
  }
  const byPath = await chat.sbSelect('chat_messages', 'attachment_path=eq.' + encodeURIComponent(objectPath) + '&select=*');
  if (byPath && byPath[0]) return byPath[0];
  try {
    const byOriginal = await chat.sbSelect('chat_messages', 'attachment_original_path=eq.' + encodeURIComponent(objectPath) + '&select=*');
    return byOriginal && byOriginal[0] ? byOriginal[0] : null;
  } catch (err) {
    if (missingColumnError(err)) return null;
    throw err;
  }
}

function localTicketPath() {
  return path.join(process.cwd(), '.data', 'chat-tickets.json');
}

function loadLocalTickets() {
  try { return JSON.parse(fs.readFileSync(localTicketPath(), 'utf8')); }
  catch (e) { return {}; }
}

function saveLocalTickets(tickets) {
  fs.mkdirSync(path.dirname(localTicketPath()), { recursive: true });
  fs.writeFileSync(localTicketPath(), JSON.stringify(tickets, null, 2));
}

async function rememberTicket(ticket) {
  if (chat.localStoreEnabled()) {
    const tickets = loadLocalTickets();
    tickets[ticket.jti] = { conversationId: ticket.conversationId, path: ticket.path, expiresAt: ticket.exp, messageId: null };
    saveLocalTickets(tickets);
    return;
  }
  try {
    await chat.sb('/rest/v1/chat_upload_tickets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({
        jti: ticket.jti,
        conversation_id: ticket.conversationId,
        object_path: ticket.path,
        expires_at: new Date(ticket.exp).toISOString()
      })
    });
  } catch (err) {
    if (!missingColumnError(err)) throw err;
  }
}

async function readStoredTicket(jti) {
  if (!jti) return null;
  if (chat.localStoreEnabled()) return loadLocalTickets()[jti] || null;
  try {
    const rows = await chat.sbSelect('chat_upload_tickets', 'jti=eq.' + encodeURIComponent(jti) + '&select=*');
    return rows && rows[0] ? rows[0] : null;
  } catch (err) {
    if (missingColumnError(err)) return null;
    throw err;
  }
}

async function claimTicket(jti) {
  if (!jti) return true;
  const stamp = new Date().toISOString();
  if (chat.localStoreEnabled()) {
    return withLocalWrite(() => {
      const tickets = loadLocalTickets();
      const row = tickets[jti];
      if (!row) {
        tickets[jti] = { messageId: null, usedAt: stamp, claimedAt: stamp };
        saveLocalTickets(tickets);
        return true;
      }
      if (row.usedAt || row.messageId || row.claimedAt) return false;
      row.claimedAt = stamp;
      row.usedAt = stamp;
      saveLocalTickets(tickets);
      return true;
    });
  }
  try {
    const data = await chat.sb('/rest/v1/chat_upload_tickets?jti=eq.' + encodeURIComponent(jti) + '&used_at=is.null', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ used_at: stamp })
    });
    return Array.isArray(data) && data[0] ? true : false;
  } catch (err) {
    if (missingColumnError(err)) return true;
    throw err;
  }
}

async function waitForTicketMessage(ticket) {
  for (let i = 0; i < 20; i++) {
    const byPath = await findMessageByPath(ticket.path);
    if (byPath) return byPath;
    const stored = await readStoredTicket(ticket.jti);
    const messageId = stored && (stored.message_id || stored.messageId);
    if (messageId) {
      const prior = await chat.findMessage(messageId);
      if (prior) return prior;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return findMessageByPath(ticket.path);
}

async function markTicketUsed(jti, messageId) {
  if (!jti) return;
  if (chat.localStoreEnabled()) {
    const tickets = loadLocalTickets();
    if (tickets[jti]) {
      tickets[jti].messageId = messageId;
      tickets[jti].usedAt = new Date().toISOString();
      saveLocalTickets(tickets);
    }
    return;
  }
  try {
    await chat.sb('/rest/v1/chat_upload_tickets?jti=eq.' + encodeURIComponent(jti), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ message_id: messageId, used_at: new Date().toISOString() })
    });
  } catch (err) {
    if (!missingColumnError(err)) throw err;
  }
}

async function patchMessage(id, patch) {
  if (chat.localStoreEnabled()) {
    const storePath = path.join(process.cwd(), '.data', 'chat-store.json');
    const store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    const row = (store.messages || []).find((m) => m.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
    return row;
  }
  const data = await chat.sb('/rest/v1/chat_messages?id=eq.' + encodeURIComponent(id), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify(patch)
  });
  return Array.isArray(data) ? data[0] : data;
}

async function claimTranscode(message) {
  const now = Date.now();
  const lockedAt = message.attachment_locked_at ? Date.parse(message.attachment_locked_at) : 0;
  const stale = message.attachment_status === 'processing' && (!lockedAt || now - lockedAt > TRANSCODE_LOCK_MS);
  if (message.attachment_status !== 'pending' && !stale) return null;
  const stamp = new Date(now).toISOString();
  if (chat.localStoreEnabled()) {
    return withLocalWrite(() => {
      const storePath = path.join(process.cwd(), '.data', 'chat-store.json');
      const store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      const row = (store.messages || []).find((m) => m.id === message.id);
      if (!row) return null;
      const rowLocked = row.attachment_locked_at ? Date.parse(row.attachment_locked_at) : 0;
      const rowStale = row.attachment_status === 'processing' && (!rowLocked || now - rowLocked > TRANSCODE_LOCK_MS);
      if (row.attachment_status !== 'pending' && !rowStale) return null;
      if (stale && String(row.attachment_locked_at || '') !== String(message.attachment_locked_at || '')) return null;
      row.attachment_status = 'processing';
      row.attachment_locked_at = stamp;
      fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
      return row;
    });
  }
  let filter = stale
    ? 'id=eq.' + encodeURIComponent(message.id) + '&attachment_status=eq.processing'
    : 'id=eq.' + encodeURIComponent(message.id) + '&attachment_status=eq.pending';
  if (stale) {
    filter += message.attachment_locked_at
      ? '&attachment_locked_at=eq.' + encodeURIComponent(message.attachment_locked_at)
      : '&attachment_locked_at=is.null';
  }
  const data = await chat.sb('/rest/v1/chat_messages?' + filter, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify({ attachment_status: 'processing', attachment_locked_at: stamp })
  });
  return Array.isArray(data) && data[0] ? data[0] : null;
}

function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(httpError('Files must be 50 MB or smaller.', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleUploadUrl(req, res) {
  if (req.method !== 'POST') return chat.send(res, 405, { error: 'Method not allowed' });
  const body = await chat.readBody(req);
  const actor = await resolveActor(req, body);
  const originalName = String(body.name || 'attachment');
  const name = shortenFileName(originalName);
  const mime = normalizeMime(body.mime, originalName);
  const size = Number(body.size || 0);
  if (!isAllowedUpload(body.mime, originalName) || !mime) {
    return chat.send(res, 400, { error: 'Send a picture, PDF, or video. Videos can be MP4, MOV, 3GP, WebM, or MKV.' });
  }
  if (!size || size < 1) return chat.send(res, 400, { error: 'The file is empty.' });
  const video = isVideoMime(mime, name);
  const schemaReady = await videoSchemaReady();
  if (video && !schemaReady) {
    return chat.send(res, 503, { error: 'Video chat needs supabase/chat-video.sql before a video can be sent.' });
  }
  const maxBytes = schemaReady ? chat.MAX_UPLOAD_BYTES : chat.MAX_FILE_BYTES;
  if (size > maxBytes) {
    return chat.send(res, 400, { error: schemaReady ? 'Files must be 50 MB or smaller.' : 'Files must be 3 MB or smaller until chat video setup is finished.' });
  }
  const ext = fileExt(name);
  const filename = crypto.randomUUID() + (video ? '.orig.' : '.') + ext;
  const objectPath = safeObjectPath(actor.conversation.id, filename);
  const ticketPayload = {
    jti: crypto.randomUUID(),
    conversationId: actor.conversation.id,
    path: objectPath,
    mime,
    size,
    name,
    role: actor.role,
    video,
    exp: Date.now() + TICKET_TTL_MS
  };
  await rememberTicket(ticketPayload);
  const ticket = signTicket(ticketPayload);
  const signed = await createSignedUpload(objectPath);
  return chat.send(res, 200, {
    path: objectPath,
    ticket,
    uploadUrl: signed.uploadUrl,
    token: signed.token,
    method: signed.method,
    mime,
    video,
    local: chat.localStoreEnabled()
  });
}

async function handleLocalUpload(req, res) {
  if (!chat.localStoreEnabled()) return chat.send(res, 404, { error: 'Unknown chat action.' });
  if (req.method !== 'PUT' && req.method !== 'POST') return chat.send(res, 405, { error: 'Method not allowed' });
  const ticket = readTicket(String((req.query && req.query.ticket) || chat.bearer(req) || ''));
  const storedTicket = await readStoredTicket(ticket.jti);
  if (storedTicket && (storedTicket.messageId || storedTicket.message_id || storedTicket.usedAt || storedTicket.used_at)) {
    return chat.send(res, 409, { error: 'That upload link has already been used.' });
  }
  const dest = path.join(chat.filesDir(), ticket.path);
  if (fs.existsSync(dest)) return chat.send(res, 409, { error: 'That upload link has already been used.' });
  const buf = await readRawBody(req, chat.MAX_UPLOAD_BYTES);
  if (!buf.length) return chat.send(res, 400, { error: 'The file is empty.' });
  if (buf.length > chat.MAX_UPLOAD_BYTES) return chat.send(res, 400, { error: 'Files must be 50 MB or smaller.' });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  return chat.send(res, 200, { stored: true, size: buf.length });
}

async function insertAttachmentMessage(actor, ticket, storedSize, text, schemaReady) {
  const video = !!ticket.video;
  const row = {
    conversation_id: actor.conversation.id,
    sender: actor.role === 'staff' ? 'staff' : 'customer',
    body: text || null,
    attachment_path: ticket.path,
    attachment_name: ticket.name,
    attachment_mime: ticket.mime,
    attachment_size: storedSize || ticket.size
  };
  if (schemaReady) {
    row.attachment_status = video ? 'pending' : 'ready';
    row.attachment_original_path = video ? ticket.path : null;
    row.attachment_original_mime = ticket.mime;
    row.attachment_original_name = ticket.name;
  }
  try {
    return await chat.insertMessage(row);
  } catch (err) {
    if (!missingColumnError(err) || video) throw err;
    delete row.attachment_status;
    delete row.attachment_original_path;
    delete row.attachment_original_mime;
    delete row.attachment_original_name;
    return chat.insertMessage(row);
  }
}

async function handleCompleteUpload(req, res) {
  if (req.method !== 'POST') return chat.send(res, 405, { error: 'Method not allowed' });
  const body = await chat.readBody(req);
  const actor = await resolveActor(req, body);
  const ticket = readTicket(body.ticket);
  if (ticket.conversationId !== actor.conversation.id) {
    return chat.send(res, 403, { error: 'That upload does not belong to this chat.' });
  }
  if (ticket.role !== actor.role) {
    return chat.send(res, 403, { error: 'That upload does not belong to this chat.' });
  }
  if (ticket.path.indexOf(actor.conversation.id + '/') !== 0) {
    return chat.send(res, 403, { error: 'That upload path is not allowed.' });
  }
  const existing = await findMessageByPath(ticket.path);
  if (existing) {
    return chat.send(res, 200, {
      delivered: true,
      message: chat.publicMessage(existing),
      conversation: chat.publicConversation(actor.conversation)
    });
  }
  const claimed = await claimTicket(ticket.jti);
  if (!claimed) {
    const prior = await waitForTicketMessage(ticket);
    if (prior) {
      return chat.send(res, 200, {
        delivered: true,
        message: chat.publicMessage(prior),
        conversation: chat.publicConversation(actor.conversation)
      });
    }
    return chat.send(res, 409, { error: 'That upload is already being saved.' });
  }
  const head = await readObjectHead(ticket.path, 64);
  if (!head) return chat.send(res, 400, { error: 'The file did not finish uploading.' });
  if (head.size && head.size > chat.MAX_UPLOAD_BYTES) {
    await deleteObject(ticket.path);
    return chat.send(res, 400, { error: 'Files must be 50 MB or smaller.' });
  }
  if (!magicMatches(ticket.mime, head.buf)) {
    await deleteObject(ticket.path);
    return chat.send(res, 400, { error: 'That file does not match its picture, PDF, or video type.' });
  }
  const schemaReady = await videoSchemaReady();
  if (ticket.video && !schemaReady) {
    return chat.send(res, 503, { error: 'Video chat needs supabase/chat-video.sql before a video can be sent.' });
  }
  const text = chat.cleanMessage(body.body);
  let message;
  try {
    message = await insertAttachmentMessage(actor, ticket, head.size, text, schemaReady);
  } catch (err) {
    if (!uniqueViolation(err)) throw err;
    message = await findMessageByPath(ticket.path);
    if (!message) throw err;
  }
  await markTicketUsed(ticket.jti, message.id);
  const patch = {
    last_message_at: message.created_at,
    last_message_preview: chat.previewOf(text, { mime: ticket.mime, name: ticket.name })
  };
  if (actor.role === 'customer') patch.unread_for_staff = true;
  const fish = chat.fishSnapshot(body.fish);
  if (fish) Object.assign(patch, fish);
  const updated = await chat.updateConversation(actor.conversation.id, patch);
  return chat.send(res, 200, {
    delivered: true,
    message: chat.publicMessage(message),
    conversation: chat.publicConversation(updated || actor.conversation)
  });
}

function isVideoMessage(message) {
  const mime = String((message && (message.attachment_original_mime || message.attachment_mime)) || '');
  const name = String((message && (message.attachment_original_name || message.attachment_name)) || '');
  return mime.indexOf('video/') === 0 || isVideoMime(mime, name);
}

async function transcodeMessage(message) {
  const originalPath = message.attachment_original_path || message.attachment_path;
  if (!originalPath) throw httpError('File not found.', 404);
  const inputBuf = await chat.downloadObject(originalPath);
  const inExt = path.extname(originalPath) || '.bin';
  const inputPath = media.tempFile(inExt);
  const outputPath = media.tempFile('.mp4');
  fs.writeFileSync(inputPath, inputBuf);
  try {
    await media.transcodeChatVideo(inputPath, outputPath);
    const outBuf = fs.readFileSync(outputPath);
    const outputObject = message.conversation_id + '/' + crypto.randomUUID() + '.mp4';
    await chat.uploadObject(outputObject, outBuf, 'video/mp4');
    const updated = await patchMessage(message.id, {
      attachment_path: outputObject,
      attachment_mime: 'video/mp4',
      attachment_size: outBuf.length,
      attachment_name: String(message.attachment_original_name || message.attachment_name || 'video').replace(/\.[^.]+$/, '') + '.mp4',
      attachment_status: 'ready',
      attachment_locked_at: null
    });
    return updated || message;
  } finally {
    try { fs.unlinkSync(inputPath); } catch (e) {}
    try { fs.unlinkSync(outputPath); } catch (e) {}
  }
}

async function handleTranscode(req, res) {
  if (req.method !== 'POST') return chat.send(res, 405, { error: 'Method not allowed' });
  const body = await chat.readBody(req);
  const message = await chat.findMessage(String(body.id || ''));
  if (!message) return chat.send(res, 404, { error: 'File not found.' });
  const staffOk = chat.verifyStaffToken(chat.bearer(req));
  if (!staffOk) {
    const conversation = await chat.requireCustomer(req);
    if (conversation.id !== message.conversation_id) {
      return chat.send(res, 403, { error: 'You can only process files from your own chat.' });
    }
  }
  if (!isVideoMessage(message)) {
    return chat.send(res, 400, { error: 'Only a pending video can be compressed.' });
  }
  if (message.attachment_status === 'ready') {
    return chat.send(res, 200, { message: chat.publicMessage(message) });
  }
  if (message.attachment_status === 'failed') {
    return chat.send(res, 200, { message: chat.publicMessage(message) });
  }
  const claimed = await claimTranscode(message);
  if (!claimed) {
    const current = await chat.findMessage(message.id);
    return chat.send(res, 200, { message: chat.publicMessage(current || message) });
  }
  try {
    const updated = await transcodeMessage(claimed);
    return chat.send(res, 200, { message: chat.publicMessage(updated) });
  } catch (e) {
    const failed = await patchMessage(message.id, { attachment_status: 'failed', attachment_locked_at: null });
    return chat.send(res, 200, {
      message: chat.publicMessage(failed || Object.assign({}, message, { attachment_status: 'failed' })),
      error: 'The video could not be compressed. The original file is still available.'
    });
  }
}

async function handleFileUrl(req, res) {
  if (req.method !== 'GET') return chat.send(res, 405, { error: 'Method not allowed' });
  const message = await chat.findMessage(String((req.query && req.query.id) || ''));
  if (!message || !(message.attachment_path || message.attachment_original_path)) {
    return chat.send(res, 404, { error: 'File not found.' });
  }
  const staffOk = chat.verifyStaffToken(chat.bearer(req));
  if (!staffOk) {
    const conversation = await chat.requireCustomer(req);
    if (conversation.id !== message.conversation_id) {
      return chat.send(res, 403, { error: 'You can only open files from your own chat.' });
    }
  }
  const preferOriginal = String((req.query && req.query.original) || '') === '1' || message.attachment_status === 'failed' || message.attachment_status === 'processing' || message.attachment_status === 'pending';
  const objectPath = preferOriginal
    ? (message.attachment_original_path || message.attachment_path)
    : (message.attachment_path || message.attachment_original_path);
  if (chat.localStoreEnabled()) {
    const play = chat.signPlayToken(message.id);
    return chat.send(res, 200, {
      url: '/api/chat/file?id=' + encodeURIComponent(message.id) + '&play=' + encodeURIComponent(play) + (preferOriginal ? '&original=1' : ''),
      mime: preferOriginal ? (message.attachment_original_mime || message.attachment_mime) : message.attachment_mime,
      name: message.attachment_name || 'attachment',
      status: message.attachment_status || 'ready',
      local: true
    });
  }
  const url = await createSignedRead(objectPath);
  return chat.send(res, 200, {
    url,
    mime: preferOriginal ? (message.attachment_original_mime || message.attachment_mime) : (message.attachment_mime || 'application/octet-stream'),
    name: message.attachment_name || 'attachment',
    status: message.attachment_status || 'ready'
  });
}

async function handleUploadAction(req, res, action) {
  try {
    if (action === 'upload-url') return await handleUploadUrl(req, res);
    if (action === 'local-upload') return await handleLocalUpload(req, res);
    if (action === 'complete-upload') return await handleCompleteUpload(req, res);
    if (action === 'transcode') return await handleTranscode(req, res);
    if (action === 'file-url') return await handleFileUrl(req, res);
    return chat.send(res, 404, { error: 'Unknown chat action.' });
  } catch (err) {
    const status = err.status || 500;
    return chat.send(res, status, {
      error: status >= 500 ? 'The chat service could not complete that request. The message was not delivered.' : (err.message || 'Request failed'),
      delivered: false
    });
  }
}

module.exports = {
  handleUploadAction,
  transcodeMessage,
  normalizeMime,
  isVideoMime,
  magicMatches,
  isAllowedUpload
};
