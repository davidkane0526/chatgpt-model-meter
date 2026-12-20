(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof window !== 'undefined' && root === window) api.start();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // muse.ai MAIN-world bridge.
  // The subscription server-action ID rotates on every deploy. Chunk
  // discovery in muse-usage.js usually finds the new ID, but whenever the
  // page itself calls the action (the user opens Settings), this bridge
  // reports the ID and the subscription reply to the ISOLATED adapter so the
  // cache stays fresh. It only inspects same-origin POSTs that carry a
  // `next-action` header, only forwards replies that look like the
  // subscription payload, and never touches conversation traffic.

  const BRIDGE_SOURCE = 'yy-muse-bridge';
  const MESSAGE_CAPTURED = 'YY_MUSE_SUBSCRIPTION_CAPTURED';
  const MAX_FORWARD_CHARS = 200_000;

  function headerValue(headers, name) {
    if (!headers) return '';
    const wanted = name.toLowerCase();
    try {
      if (typeof headers.get === 'function') return headers.get(name) || '';
    } catch {}
    if (Array.isArray(headers)) {
      for (const pair of headers) {
        if (Array.isArray(pair) && String(pair[0]).toLowerCase() === wanted) return String(pair[1] || '');
      }
      return '';
    }
    if (typeof headers === 'object') {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === wanted) return String(headers[key] || '');
      }
    }
    return '';
  }

  function looksLikeSubscriptionText(text) {
    const src = String(text || '');
    return src.includes('subscription') && (src.includes('percentUsed') || src.includes('topupBalance'));
  }

  // The subscription action is the one whose argument carries
  // includeAgreement; matching the request as well as the reply keeps the
  // capture working if the reply shape changes.
  function isSubscriptionRequest(info) {
    return Boolean(info?.actionId) && String(info?.bodyText || '').includes('includeAgreement');
  }

  function requestInfo(input, init, origin) {
    let url = '';
    let method = '';
    let headers = init?.headers;
    if (typeof input === 'string' || input instanceof URL) {
      url = String(input);
    } else if (input && typeof input === 'object') {
      url = String(input.url || '');
      method = String(input.method || '');
      if (!headers) headers = input.headers;
    }
    if (init?.method) method = String(init.method);
    let sameOrigin = false;
    try {
      sameOrigin = new URL(url, origin).origin === origin;
    } catch {}
    return {
      sameOrigin,
      method: (method || 'GET').toUpperCase(),
      actionId: headerValue(headers, 'next-action'),
      bodyText: typeof init?.body === 'string' ? init.body : ''
    };
  }

  function start() {
    if (window.__YY_MUSE_BRIDGE__) return;
    window.__YY_MUSE_BRIDGE__ = true;
    const originalFetch = window.fetch;
    if (typeof originalFetch !== 'function') return;

    window.fetch = function (...args) {
      const promise = originalFetch.apply(this, args);
      try {
        const info = requestInfo(args[0], args[1], location.origin);
        if (info.sameOrigin && info.method === 'POST' && /^[0-9a-f]{32,64}$/i.test(info.actionId)) {
          promise.then((response) => {
            try {
              response.clone().text().then((text) => {
                if (!looksLikeSubscriptionText(text) && !isSubscriptionRequest(info)) return;
                window.postMessage({
                  source: BRIDGE_SOURCE,
                  type: MESSAGE_CAPTURED,
                  actionId: info.actionId.toLowerCase(),
                  text: text.slice(0, MAX_FORWARD_CHARS)
                }, '*');
              }).catch(() => {});
            } catch {}
          }).catch(() => {});
        }
      } catch {}
      return promise;
    };
  }

  return { headerValue, looksLikeSubscriptionText, isSubscriptionRequest, requestInfo, start };
});
