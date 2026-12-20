(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof window !== 'undefined' && root === window) api.start();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // muse.ai usage adapter (ISOLATED world).
  // Muse has no public usage API: the Settings dialog reads the weekly
  // allowance through a Next.js server action (`fetchSubscriptionAction`).
  // This adapter posts that same action with the browser's existing session
  // cookie and normalizes the React Flight reply into the widget.js payload
  // shape. The action ID changes on every muse.ai deploy, so it is
  // discovered from the page's static chunks (by export name), cached only
  // after a successful response, and rediscovered once on HTTP 400/404/409.
  // muse-bridge.js (MAIN world) also reports the ID/response whenever the
  // page itself calls the action (e.g. the user opens Settings), which keeps
  // the cache fresh even if chunk discovery breaks after a site change.

  const SOURCE_OUT = 'yy-codex-usage-meter';
  const SOURCE_IN = 'yy-codex-usage-widget';
  const BRIDGE_SOURCE = 'yy-muse-bridge';
  const MESSAGE_DATA = 'YY_CODEX_USAGE_DATA';
  const MESSAGE_ERROR = 'YY_CODEX_USAGE_ERROR';
  const MESSAGE_REQUEST = 'YY_CODEX_USAGE_REQUEST';
  const MESSAGE_CAPTURED = 'YY_MUSE_SUBSCRIPTION_CAPTURED';
  const ACTION_ID_KEY = 'yyMuseActionId';
  const ACTION_NAME = 'fetchSubscriptionAction';
  const POLL_MS = 60_000;
  const SEVEN_DAY_S = 604_800;
  const MAX_PAGE_CHUNKS = 160;
  const MAX_REFERENCED_CHUNKS = 64;
  const CHUNK_BATCH = 12;
  const DISCOVERY_DEADLINE_MS = 30_000;
  const MAX_CHUNK_BYTES = 2_000_000;

  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const clampPct = (v) => Math.min(100, Math.max(0, Math.round(v * 10) / 10));
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');

  function planFromTier(tier) {
    if (!tier || typeof tier !== 'object') return '';
    const code = String(tier.tierCode || '').toUpperCase();
    if (code === 'HATCH_FREE') return 'free';
    if (code === 'PRODUCT_TIER_1') return 'power';
    if (code === 'PRODUCT_TIER_2') return 'maximum';
    const name = String(tier.name || '').toLowerCase();
    if (name.includes('maximum') || name.includes('max')) return 'maximum';
    if (name.includes('power')) return 'power';
    if (name.includes('free')) return 'free';
    if (tier.isPaid === false) return 'free';
    return '';
  }

  function toEpochSeconds(value) {
    const n = num(value);
    if (n != null && n > 0) return Math.floor(n > 1e12 ? n / 1000 : n);
    if (typeof value === 'string' && value) {
      const ms = Date.parse(value);
      if (Number.isFinite(ms)) return Math.floor(ms / 1000);
    }
    return null;
  }

  // Additional (top-up) tokens never expire and are separate from the weekly
  // window. Prefer the website's own "N% used (... tokens left)" label;
  // fall back to balance/total. topupBalance/topupTotal are Muse's internal
  // counters, not token counts, so only their ratio is used.
  function topupWindow(sub) {
    const balance = num(sub?.topupBalance);
    const total = num(sub?.topupTotal);
    const valueLabel = str(sub?.topupRowValueLabel);
    const labelMatch = valueLabel.match(/(\d+(?:\.\d+)?)\s*%\s*used/i);
    let usedPercent = labelMatch ? clampPct(Number(labelMatch[1])) : null;
    if (usedPercent == null && total != null && total > 0 && balance != null) {
      usedPercent = clampPct((1 - balance / total) * 100);
    }
    if (usedPercent == null) return null;
    if (!valueLabel && !(total > 0)) return null;
    return { used_percent: usedPercent, limit_window_seconds: null };
  }

  // subscription -> widget.js payload. Muse meters one weekly window;
  // primary_window stays null and the top-up rides along under `muse` so
  // widget.js can label the rows 7d / Extra instead of 5h / 7d.
  function normalizeSubscription(sub) {
    if (!sub || typeof sub !== 'object') return null;
    const usage = sub.usage && typeof sub.usage === 'object' ? sub.usage : {};
    const stateText = `${usage.state || ''} ${usage.quotaStatus || ''}`;
    const unlimited = /unlimited/i.test(stateText);
    const percentUsed = num(usage.percentUsed);
    if (percentUsed == null && !unlimited) return null;

    const weekly = { used_percent: unlimited ? 0 : clampPct(percentUsed), limit_window_seconds: SEVEN_DAY_S };
    const resetAt = toEpochSeconds(usage.resetsAt);
    if (resetAt != null && !unlimited) weekly.reset_at = resetAt;

    const tier = sub.tier && typeof sub.tier === 'object' ? sub.tier : {};
    const topup = topupWindow(sub);
    return {
      site: 'muse',
      plan_type: planFromTier(tier),
      rate_limit: { primary_window: null, secondary_window: weekly },
      muse: {
        tierName: str(tier.name),
        tierCode: str(tier.tierCode),
        isPaid: tier.isPaid === true,
        unlimited,
        quotaStatus: str(usage.quotaStatus),
        usageRowLabel: str(sub.usageRowLabel),
        usageRowValueLabel: str(sub.usageRowValueLabel),
        statusSubtitle: str(sub.statusSubtitle),
        topup_window: topup,
        topup: topup ? {
          label: str(sub.topupRowLabel) || 'Additional tokens',
          valueLabel: str(sub.topupRowValueLabel),
          balance: num(sub.topupBalance),
          total: num(sub.topupTotal)
        } : null
      }
    };
  }

  // The server action replies with React Flight text (`text/x-component`):
  // lines like `1:{"success":true,"subscription":{...}}`. Scan every line
  // (and the whole body as plain JSON) for the subscription object.
  function parseFlightSubscription(text) {
    if (text && typeof text === 'object') {
      return text.subscription && typeof text.subscription === 'object' ? text.subscription : null;
    }
    const src = String(text || '');
    const candidates = [src, ...src.split('\n').map((line) => line.replace(/^\s*\d+:/, ''))];
    for (const candidate of candidates) {
      const trimmed = candidate.trim();
      if (!trimmed.startsWith('{')) continue;
      let parsed;
      try { parsed = JSON.parse(trimmed); } catch { continue; }
      if (parsed?.subscription && typeof parsed.subscription === 'object') return parsed.subscription;
      if (parsed && typeof parsed === 'object' && (parsed.tier || parsed.usage)) return parsed;
    }
    return null;
  }

  function isLoggedOutHtml(text) {
    const normalized = String(text || '').replace(/\\"/g, '"');
    return /"kind"\s*:\s*"loggedOut"/.test(normalized);
  }

  // The action is referenced by export name in a lazily loaded client chunk:
  // createServerReference("<id>", callServer, void 0, findSourceMapURL,
  // "fetchSubscriptionAction"). The ID is a hex digest that rotates per deploy.
  function extractActionId(chunkText) {
    const src = String(chunkText || '').replace(/\\"/g, '"');
    if (!src.includes(ACTION_NAME)) return '';
    const exact = src.match(new RegExp(
      `createServerReference\\(\\s*["']([0-9a-f]{32,64})["'][^)]*?["']${ACTION_NAME}["']\\s*\\)`, 'i'));
    if (exact) return exact[1].toLowerCase();
    // Bundler output varies: the export name may precede the ID, the
    // createServerReference callee may be aliased/minified, and neighbouring
    // actions (fetchSubscriptionPlansAction) carry their own IDs. Search a
    // window around each exact-name occurrence and take the closest hex ID,
    // skipping windows that belong to the plans action.
    let best = '';
    let bestDistance = Infinity;
    let index = src.indexOf(ACTION_NAME);
    while (index >= 0) {
      const after = src.slice(index + ACTION_NAME.length, index + ACTION_NAME.length + 8);
      if (!after.startsWith('Plans')) {
        const start = Math.max(0, index - 600);
        const windowText = src.slice(start, index + ACTION_NAME.length + 600);
        for (const match of windowText.matchAll(/["']([0-9a-f]{32,64})["']/gi)) {
          const distance = Math.abs((start + match.index) - index);
          if (distance < bestDistance) { bestDistance = distance; best = match[1].toLowerCase(); }
        }
      }
      index = src.indexOf(ACTION_NAME, index + ACTION_NAME.length);
    }
    return best;
  }

  // Static chunk URLs from page HTML / flight data / loader chunks. Handles
  // both `_next/static/chunks/` and `_next/static/immutable/chunks/`, with or
  // without the leading `/_next/`, and escaped slashes from flight payloads.
  // muse.ai is a Turbopack build: the settings files are not referenced by
  // URL from the page. An app chunk preloads settings via
  // `e.A(<module>).then(({preloadHatchSettingsData…` and a loader chunk's
  // module table maps that module id to its file list:
  // `,<module>,e=>{e.v(t=>Promise.all(["static/chunks/…", …]))}`.
  // (Same loader format CodexBar's museai provider parses.)
  function findSettingsLoaderPaths(text) {
    const src = String(text || '');
    let moduleId = /\.A\((\d+)\)\.then\(\(\{[^}]*Settings/.exec(src)?.[1] || '';
    if (!moduleId) {
      const marker = src.indexOf('preloadHatchSettings');
      if (marker >= 0) {
        const before = src.slice(Math.max(0, marker - 300), marker);
        const matches = [...before.matchAll(/\.A\((\d+)\)/g)];
        moduleId = matches.at(-1)?.[1] || '';
      }
    }
    if (!moduleId) return [];
    const loaderPatterns = [
      new RegExp(`[,{\\[]${moduleId}[,:]\\w+=>\\{\\w+\\.v\\(\\w+=>Promise\\.all\\(\\[([^\\]]*)`),
      new RegExp(`[,{\\[]${moduleId}[,:]\\w+=>\\{\\w+\\.\\w+\\(\\w+=>Promise\\.all\\(\\[([^\\]]*)`),
      new RegExp(`[,{\\[]${moduleId}[,:]\\w+=>Promise\\.all\\(\\[([^\\]]*)`)
    ];
    for (const pattern of loaderPatterns) {
      const loader = pattern.exec(src);
      if (loader) return extractChunkUrls(loader[1]);
    }
    return [];
  }

  function extractChunkUrls(text) {
    const src = String(text || '').replace(/\\\//g, '/');
    const found = new Set();
    const pattern = /(?:\/_next)?\/?static\/(?:immutable\/)?chunks\/[A-Za-z0-9._\-/%[\]()~@]+\.js/g;
    for (const match of src.matchAll(pattern)) {
      const raw = match[0];
      const path = raw.startsWith('/_next/') ? raw
        : raw.startsWith('/static/') ? `/_next${raw}` : `/_next/${raw}`;
      found.add(path);
    }
    return [...found];
  }

  function start() {
    if (window.__YY_MUSE_USAGE__) return;
    window.__YY_MUSE_USAGE__ = true;

    let actionId = '';
    let actionIdLoaded = null;
    let lastPayload = null;
    let lastFetchAt = 0;
    let inFlight = null;
    let retryTimer = 0;

    const post = (type, extra) => window.postMessage({ source: SOURCE_OUT, type, ...extra }, '*');

    function loadCachedActionId() {
      if (!actionIdLoaded) {
        actionIdLoaded = (async () => {
          try {
            const stored = await chrome.storage.local.get(ACTION_ID_KEY);
            if (typeof stored?.[ACTION_ID_KEY] === 'string') actionId = stored[ACTION_ID_KEY];
          } catch {}
          return actionId;
        })();
      }
      return actionIdLoaded;
    }

    function cacheActionId(id) {
      actionId = id || '';
      try {
        if (id) chrome.storage.local.set({ [ACTION_ID_KEY]: id });
        else chrome.storage.local.remove(ACTION_ID_KEY);
      } catch {}
    }

    function acceptPayload(payload, id) {
      if (id) cacheActionId(id);
      lastPayload = payload;
      lastFetchAt = Date.now();
      post(MESSAGE_DATA, { payload, fetchedAt: lastFetchAt });
      window.dispatchEvent(new CustomEvent('yy-muse-usage-refreshed', { detail: payload }));
      return payload;
    }

    async function callActionOnce(id, path) {
      const res = await fetch(path, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'next-action': id,
          'content-type': 'text/plain;charset=UTF-8',
          accept: 'text/x-component'
        },
        body: '[{"includeAgreement":false}]'
      });
      const text = await res.text();
      let finalHost = '';
      try { finalHost = new URL(res.url).hostname; } catch {}
      if ((finalHost && finalHost !== location.hostname) || res.status === 401 || res.status === 403) {
        const err = new Error('Muse session expired — sign in to muse.ai, then click the card to retry');
        err.auth = true;
        throw err;
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const sub = parseFlightSubscription(text);
      if (!sub) {
        if (isLoggedOutHtml(text)) {
          const err = new Error('Muse session expired — sign in to muse.ai, then click the card to retry');
          err.auth = true;
          throw err;
        }
        throw new Error('Muse subscription response not recognized');
      }
      const payload = normalizeSubscription(sub);
      if (!payload) throw new Error('Muse subscription response has no weekly usage');
      return payload;
    }

    // Server actions are normally posted to the current page URL; the root
    // path is the documented fallback. A 404 from both means a stale ID.
    async function callAction(id) {
      const paths = [...new Set([location.pathname || '/', '/'])];
      let lastError = null;
      for (const path of paths) {
        try {
          return await callActionOnce(id, path);
        } catch (error) {
          if (error?.auth || ![404, 405].includes(error?.status)) throw error;
          lastError = error;
        }
      }
      throw lastError;
    }

    async function fetchChunkText(path, deadline) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller
        ? setTimeout(() => controller.abort(), Math.max(1_000, deadline - Date.now()))
        : 0;
      try {
        // Static chunks need no session cookie; keep credentials off them.
        const res = await fetch(path, { credentials: 'omit', cache: 'default', signal: controller?.signal });
        if (!res.ok) return '';
        const length = Number(res.headers.get('content-length'));
        if (Number.isFinite(length) && length > MAX_CHUNK_BYTES) return '';
        return await res.text();
      } catch {
        return '';
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    // Bounded discovery: page chunks first (script tags, performance entries,
    // and the signed-in page HTML), then one level of chunks those reference
    // (the lazy Settings loader). Batches of eight, 20s deadline overall.
    async function discoverActionId() {
      const deadline = Date.now() + DISCOVERY_DEADLINE_MS;
      const seen = new Set();
      const queue = [];
      const enqueue = (urls, cap) => {
        for (const url of urls) {
          if (seen.has(url) || queue.length >= cap) continue;
          seen.add(url);
          queue.push(url);
        }
      };

      const domUrls = [];
      document.querySelectorAll('script[src]').forEach((node) => {
        try { domUrls.push(new URL(node.src).pathname); } catch {}
      });
      try {
        performance.getEntriesByType('resource').forEach((entry) => {
          try { domUrls.push(new URL(entry.name).pathname); } catch {}
        });
      } catch {}
      enqueue(extractChunkUrls(domUrls.join('\n')), MAX_PAGE_CHUNKS);

      // Inline flight/bootstrap scripts may already name the settings chunk
      // (or, rarely, the action itself).
      let inlineText = '';
      document.querySelectorAll('script:not([src])').forEach((node) => {
        inlineText += `${node.textContent || ''}\n`;
      });
      const inlineId = extractActionId(inlineText);
      if (inlineId) return inlineId;
      enqueue(extractChunkUrls(inlineText), MAX_PAGE_CHUNKS);

      try {
        const res = await fetch('/', { credentials: 'include', cache: 'no-store' });
        let finalHost = '';
        try { finalHost = new URL(res.url).hostname; } catch {}
        const html = await res.text();
        if ((finalHost && finalHost !== location.hostname) || isLoggedOutHtml(html)) {
          const err = new Error('Muse session expired — sign in to muse.ai, then click the card to retry');
          err.auth = true;
          throw err;
        }
        const htmlId = extractActionId(html);
        if (htmlId) return htmlId;
        enqueue(extractChunkUrls(html), MAX_PAGE_CHUNKS);
      } catch (error) {
        if (error?.auth) throw error;
        // Page HTML is one discovery source among several; keep scanning.
      }

      // The settings loader hides among many page chunks; scan the likeliest
      // names first so a hit lands in the first batches, not after a minute.
      const priority = (path) => {
        const name = path.toLowerCase();
        if (name.includes('setting')) return 0;
        if (/(app|layout|page|main|runtime|webpack|turbopack)/.test(name)) return 1;
        return 2;
      };
      queue.sort((a, b) => priority(a) - priority(b));

      let referencedBudget = MAX_REFERENCED_CHUNKS;
      let scanned = 0;
      let fetched = 0;
      // The settings module id and its loader entry live in different page
      // chunks, so keep the scanned text (capped) and check the loader table
      // after every batch; settings files jump the queue the moment the
      // loader entry turns up instead of waiting behind every page chunk.
      let accumulated = inlineText;
      let loaderTried = false;
      const tryLoader = async () => {
        if (loaderTried) return '';
        const settingsPaths = findSettingsLoaderPaths(accumulated).filter((path) => !seen.has(path));
        if (!settingsPaths.length) return '';
        loaderTried = true;
        for (const path of settingsPaths) seen.add(path);
        const texts = await Promise.all(
          settingsPaths.slice(0, 32).map((path) => fetchChunkText(path, deadline))
        );
        scanned += texts.length;
        fetched += texts.filter(Boolean).length;
        for (const text of texts) {
          const id = extractActionId(text);
          if (id) return id;
        }
        return '';
      };

      const earlyId = await tryLoader();
      if (earlyId) return earlyId;

      while (queue.length && Date.now() < deadline) {
        const batch = queue.splice(0, CHUNK_BATCH);
        const texts = await Promise.all(batch.map((path) => fetchChunkText(path, deadline)));
        scanned += batch.length;
        fetched += texts.filter(Boolean).length;
        for (const text of texts) {
          if (!text) continue;
          const id = extractActionId(text);
          if (id) return id;
          if (accumulated.length < 8 * 1024 * 1024) accumulated += `\n${text}`;
          if (referencedBudget > 0) {
            const before = queue.length;
            enqueue(extractChunkUrls(text), queue.length + referencedBudget);
            referencedBudget -= queue.length - before;
          }
        }
        const loaderId = await tryLoader();
        if (loaderId) return loaderId;
      }
      throw new Error(
        `Muse subscription action not found (scanned ${scanned} chunks, ${fetched} fetched) — open Settings once, then click the card to retry`
      );
    }

    async function refresh(force) {
      if (!force && lastPayload && Date.now() - lastFetchAt < POLL_MS) {
        post(MESSAGE_DATA, { payload: lastPayload, fetchedAt: lastFetchAt });
        return lastPayload;
      }
      if (inFlight) return inFlight;
      inFlight = (async () => {
        try {
          await loadCachedActionId();
          let id = actionId || await discoverActionId();
          try {
            return acceptPayload(await callAction(id), id);
          } catch (error) {
            // A stale ID (site redeployed) is the only failure that earns a
            // rediscovery + single retry; auth/rate-limit/server errors keep
            // the cached ID and surface as-is.
            if (![400, 404, 409].includes(error?.status)) throw error;
            cacheActionId('');
            const freshId = await discoverActionId();
            if (freshId === id) throw error;
            id = freshId;
            return acceptPayload(await callAction(id), id);
          }
        } catch (error) {
          const message = error?.message || 'Unable to read Muse usage';
          post(MESSAGE_ERROR, { message });
          // Surface the failure in the panel itself (muse-model.js), not only
          // in the widget tooltip, so a broken read is diagnosable at a glance.
          window.dispatchEvent(new CustomEvent('yy-muse-usage-error', { detail: { message } }));
          throw error;
        }
      })().finally(() => { inFlight = null; });
      return inFlight;
    }

    const scheduleRetry = () => {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => refresh(true).catch(() => {}), 5_000);
    };

    window.addEventListener('message', (event) => {
      const data = event.data;
      if (event.source !== window) return;
      if (data?.source === SOURCE_IN && data.type === MESSAGE_REQUEST) {
        refresh(Boolean(data.force)).catch(scheduleRetry);
        return;
      }
      // The page itself just called fetchSubscriptionAction (Settings opened):
      // adopt its action ID and reading so the cache survives deploys even
      // when chunk discovery cannot find the lazy Settings module.
      if (data?.source === BRIDGE_SOURCE && data.type === MESSAGE_CAPTURED) {
        const sub = parseFlightSubscription(data.text);
        const payload = sub && normalizeSubscription(sub);
        if (payload) acceptPayload(payload, typeof data.actionId === 'string' ? data.actionId : '');
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - lastFetchAt >= POLL_MS) refresh(true).catch(scheduleRetry);
    });
    // A finished reply changes weekly usage; muse-model.js signals completion.
    window.addEventListener('yy-muse-turn-finished', () => setTimeout(() => refresh(true).catch(() => {}), 2_500));

    setTimeout(() => refresh(true).catch(scheduleRetry), 1_000);
    setInterval(() => { if (!document.hidden) refresh(false).catch(() => {}); }, POLL_MS);
  }

  return {
    planFromTier,
    toEpochSeconds,
    topupWindow,
    normalizeSubscription,
    parseFlightSubscription,
    isLoggedOutHtml,
    extractActionId,
    extractChunkUrls,
    findSettingsLoaderPaths,
    start
  };
});
