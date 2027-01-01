/* Umami Cloud tracking for the Alibaba storefront only.
   Replace UMAMI_WEBSITE_ID with the website ID from Umami Cloud.
   While this placeholder is unset, the tracking script is not loaded. */
(function () {
  var UMAMI_WEBSITE_ID = 'UMAMI_WEBSITE_ID';
  var AUTH_CALLBACK_KEY = 'bettaKaii.alibaba.authCallback.v1';

  function readStoredCallback() {
    try {
      var raw = JSON.parse(sessionStorage.getItem(AUTH_CALLBACK_KEY) || 'null');
      if (raw && raw.callback && !raw.done) return raw.callback;
    } catch (e) {}
    return null;
  }

  function writeStoredCallback(callback) {
    try {
      sessionStorage.setItem(AUTH_CALLBACK_KEY, JSON.stringify({ callback: callback, done: false }));
    } catch (e) {}
  }

  function captureAndStripAuthCallback() {
    if (window.__BK_AUTH_CALLBACK) return window.__BK_AUTH_CALLBACK;
    var search = new URLSearchParams(location.search);
    var hashRaw = String(location.hash || '').replace(/^#/, '');
    var hashLooksAuth = /(?:^|&)(access_token|refresh_token|error|error_code|token_hash|type)=/.test(hashRaw);
    var hash = hashLooksAuth ? new URLSearchParams(hashRaw) : null;
    var keys = ['code', 'flow', 'type', 'error', 'error_code', 'error_description', 'token_hash', 'token'];
    var captured = { search: {}, hash: {} };
    var found = false;
    keys.forEach(function (key) {
      if (search.has(key)) {
        captured.search[key] = search.get(key);
        search.delete(key);
        found = true;
      }
    });
    if (hash) {
      ['access_token', 'refresh_token', 'expires_in', 'expires_at', 'token_type', 'type', 'error', 'error_code', 'error_description', 'token_hash'].forEach(function (key) {
        if (hash.has(key)) {
          captured.hash[key] = hash.get(key);
          found = true;
        }
      });
    }
    if (!found) {
      var stored = readStoredCallback();
      if (stored) window.__BK_AUTH_CALLBACK = stored;
      return stored;
    }
    window.__BK_AUTH_CALLBACK = captured;
    writeStoredCallback(captured);
    var query = search.toString();
    var nextHash = hash ? '' : location.hash;
    history.replaceState(null, '', location.pathname + (query ? '?' + query : '') + nextHash);
    return captured;
  }

  function websiteId() {
    return String(UMAMI_WEBSITE_ID || '').trim();
  }

  function isPlaceholder(id) {
    return !id || id === 'UMAMI_WEBSITE_ID';
  }

  function isStaffView() {
    var path = String(location.pathname || '');
    if (/\/(inbox|dashboard)(\.html)?\/?$/i.test(path)) return true;
    var hash = String(location.hash || '').replace(/^#\/?/, '');
    return hash === 'dashboard' || hash.indexOf('dashboard') === 0;
  }

  function loadUmami() {
    captureAndStripAuthCallback();
    var id = websiteId();
    if (isPlaceholder(id) || isStaffView()) return;
    if (document.querySelector('script[data-website-id]')) return;
    var s = document.createElement('script');
    s.defer = true;
    s.src = 'https://cloud.umami.is/script.js';
    s.setAttribute('data-website-id', id);
    document.head.appendChild(s);
  }

  window.bkTrack = function (eventName, data) {
    if (isPlaceholder(websiteId()) || isStaffView()) return;
    try {
      if (window.umami && typeof window.umami.track === 'function') {
        if (data && typeof data === 'object') window.umami.track(eventName, data);
        else window.umami.track(eventName);
      }
    } catch (e) {}
  };

  captureAndStripAuthCallback();
  loadUmami();
  window.addEventListener('hashchange', loadUmami);
})();
