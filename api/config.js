'use strict';

const chat = require('./_lib/chat');

function env(name) {
  return String(process.env[name] || '').trim();
}

function jwtRole(token) {
  const parts = String(token || '').split('.');
  if (parts.length < 2) return '';
  try {
    const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(padded, 'base64').toString('utf8');
    const payload = JSON.parse(json);
    return String((payload && payload.role) || '');
  } catch (e) {
    return '';
  }
}

function publicAnonKey(key, serviceKey) {
  if (!key || key === serviceKey) return '';
  if (key.indexOf('sb_secret_') === 0) return '';
  if (key.indexOf('sb_publishable_') === 0) return key;
  return jwtRole(key) === 'anon' ? key : '';
}

function publicConfig() {
  const supabaseUrl = env('SUPABASE_URL').replace(/\/$/, '');
  const supabaseAnonKey = publicAnonKey(env('SUPABASE_ANON_KEY'), env('SUPABASE_SERVICE_ROLE_KEY'));
  return {
    supabaseUrl: supabaseUrl || '',
    supabaseAnonKey: supabaseAnonKey
  };
}

module.exports = function handler(req, res) {
  chat.applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(publicConfig()));
};

module.exports.publicAnonKey = publicAnonKey;
module.exports.jwtRole = jwtRole;
