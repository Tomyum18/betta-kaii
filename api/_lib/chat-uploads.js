'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const chat = require('./chat');
const media = require('./media');

const TICKET_TTL_MS = 2 * 60 * 60 * 1000;
const SIGNED_READ_SECONDS = 60 * 60;

function httpError(message, status) {
  return Object.assign(new Error(message), { status: status || 400 });
}

function extFromName(name, mime) {
  const fromMime = chat.ALLOWED_MIME[mime] || chat.VIDEO_MIME[mime];
  if (fromMime && fromMime !== 'bin') return fromMime;
  const match = String(name || '').toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return match ? match[1] : (fromMime || 'bin');
}

function normalizeMime(mime, name) {
  const value = String(mime || '').toLowerCase().trim();
  if (chat.ALLOWED_MIME[value] || chat.VIDEO_MIME[value]) return value;
  const ext = extFromName(name, value);
  const byExt = {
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
  return byExt[ext] || value || 'application/octet-stream';
}

function isVideoMime(mime, name) {
  const value = normalizeMime(mime, name);
  if (value.indexOf('video/') === 0) return true;
  return /\.(mp4|m4v|mov|qt|3gp|3gpp|3g2|webm|mkv|avi|mpeg|mpg)$/i.test(String(name || ''));
}

function isAllowedUpload(mime, name) {
  const value = normalizeMime(mime, name);
  return !!(chat.ALLOWED_MIME[value] || chat.VIDEO_MIME[value] || isVideoMime(value, name));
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
    return {
      uploadUrl: '/api/chat/local-upload',
      token: '',
      method: 'PUT'
    };
  }
  const res = await fetch(chat.supabaseUrl() + '/storage/v1/object/upload/sign/' + chat.BUCKET + '/' + objectPath, {
    method: 'POST',
    headers: {
      apikey: chat.serviceKey(),
      Authorization: 'Bearer ' + chat.serviceKey(),
      'Content-Type': 'application/json',
      'x-upsert': 'true'
    },
    body: JSON.stringify({})
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw httpError('The upload link could not be created.', 502);
  }
  const signedPath = data.url || data.signedUrl || data.signedURL || '';
  const token = data.token || '';
  const uploadUrl = signedPath
    ? (signedPath.indexOf('http') === 0 ? signedPath : chat.supabaseUrl() + '/storage/v1' + (signedPath.startsWith('/') ? signedPath : '/' + signedPath))
    : (chat.supabaseUrl() + '/storage/v1/object/upload/sign/' + chat.BUCKET + '/' + objectPath + '?token=' + encodeURIComponent(token));
  return { uploadUrl, token, method: 'PUT' };
}

async function createSignedRead(objectPath) {
  if (chat.localStoreEnabled()) {
    return '';
  }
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

async function objectExists(objectPath) {
  if (chat.localStoreEnabled()) {
    return fs.existsSync(path.join(chat.filesDir(), objectPath));
  }
  const res = await fetch(chat.supabaseUrl() + '/storage/v1/object/' + chat.BUCKET + '/' + objectPath, {
    method: 'HEAD',
    headers: {
      apikey: chat.serviceKey(),
      Authorization: 'Bearer ' + chat.serviceKey()
    }
  });
  if (res.ok) {
    return {
      size: Number(res.headers.get('content-length') || 0),
      mime: res.headers.get('content-type') || ''
    };
  }
  const get = await fetch(chat.supabaseUrl() + '/storage/v1/object/' + chat.BUCKET + '/' + objectPath, {
    headers: {
      apikey: chat.serviceKey(),
      Authorization: 'Bearer ' + chat.serviceKey()
    }
  });
  if (!get.ok) return null;
  const buf = Buffer.from(await get.arrayBuffer());
  return { size: buf.length, mime: get.headers.get('content-type') || '' };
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
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: JSON.stringify(patch)
  });
  return Array.isArray(data) ? data[0] : data;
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
  const name = chat.cleanText(body.name, 120) || 'attachment';
  const mime = normalizeMime(body.mime, name);
  const size = Number(body.size || 0);
  if (!isAllowedUpload(mime, name)) {
    return chat.send(res, 400, { error: 'Send a picture, PDF, or video. Videos can be MP4, MOV, 3GP, WebM, or MKV.' });
  }
  if (!size || size < 1) return chat.send(res, 400, { error: 'The file is empty.' });
  if (size > chat.MAX_UPLOAD_BYTES) return chat.send(res, 400, { error: 'Files must be 50 MB or smaller.' });
  const video = isVideoMime(mime, name);
  const ext = extFromName(name, mime);
  const filename = crypto.randomUUID() + (video ? '.orig.' : '.') + ext;
  const objectPath = safeObjectPath(actor.conversation.id, filename);
  const ticket = signTicket({
    conversationId: actor.conversation.id,
    path: objectPath,
    mime,
    size,
    name,
    role: actor.role,
    video,
    exp: Date.now() + TICKET_TTL_MS
  });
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
  const buf = await readRawBody(req, chat.MAX_UPLOAD_BYTES);
  if (!buf.length) return chat.send(res, 400, { error: 'The file is empty.' });
  if (buf.length > chat.MAX_UPLOAD_BYTES) return chat.send(res, 400, { error: 'Files must be 50 MB or smaller.' });
  const dest = path.join(chat.filesDir(), ticket.path);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  return chat.send(res, 200, { stored: true, size: buf.length });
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
  const stored = await objectExists(ticket.path);
  if (!stored) return chat.send(res, 400, { error: 'The file did not finish uploading.' });
  if (stored.size && stored.size > chat.MAX_UPLOAD_BYTES) {
    return chat.send(res, 400, { error: 'Files must be 50 MB or smaller.' });
  }
  const text = chat.cleanMessage(body.body);
  const video = !!ticket.video;
  const message = await chat.insertMessage({
    conversation_id: actor.conversation.id,
    sender: actor.role === 'staff' ? 'staff' : 'customer',
    body: text || null,
    attachment_path: ticket.path,
    attachment_name: ticket.name,
    attachment_mime: video ? 'video/mp4' : ticket.mime,
    attachment_size: stored.size || ticket.size,
    attachment_status: video ? 'processing' : 'ready',
    attachment_original_path: video ? ticket.path : null,
    attachment_original_mime: ticket.mime,
    attachment_original_name: ticket.name
  });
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

async function transcodeMessage(message) {
  if (!message) throw httpError('File not found.', 404);
  if (message.attachment_status === 'ready' && String(message.attachment_mime || '') === 'video/mp4' && message.attachment_path && message.attachment_path.indexOf('.orig.') === -1) {
    return message;
  }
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
      attachment_status: 'ready'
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
  if (message.attachment_status === 'ready' && String(message.attachment_mime || '').indexOf('video/') === 0) {
    return chat.send(res, 200, { message: chat.publicMessage(message) });
  }
  try {
    const updated = await transcodeMessage(message);
    return chat.send(res, 200, { message: chat.publicMessage(updated) });
  } catch (e) {
    const failed = await patchMessage(message.id, { attachment_status: 'failed' });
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
  const preferOriginal = String((req.query && req.query.original) || '') === '1' || message.attachment_status === 'failed' || message.attachment_status === 'processing';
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
  isVideoMime
};
