'use strict';

const chat = require('./_lib/chat');

function env(name) {
  return String(process.env[name] || '').trim();
}

function publicConfig() {
  const supabaseUrl = env('SUPABASE_URL').replace(/\/$/, '');
  const supabaseAnonKey = env('SUPABASE_ANON_KEY');
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
  // Never send the service role key to the browser, even if it was pasted
  // into SUPABASE_ANON_KEY by mistake.
  const anonSafe = supabaseAnonKey && supabaseAnonKey !== serviceKey ? supabaseAnonKey : '';
  return {
    supabaseUrl: supabaseUrl || '',
    supabaseAnonKey: anonSafe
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
