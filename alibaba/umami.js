/* Umami Cloud tracking for the Alibaba storefront only.
   Replace UMAMI_WEBSITE_ID with the website ID from Umami Cloud.
   While this placeholder is unset, the tracking script is not loaded. */
(function () {
  var UMAMI_WEBSITE_ID = 'UMAMI_WEBSITE_ID';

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

  loadUmami();
  window.addEventListener('hashchange', loadUmami);
})();
