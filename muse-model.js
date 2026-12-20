(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof window !== 'undefined' && root === window) api.start();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // muse.ai model line & turn-completion detector (ISOLATED world).
  // Muse has no model selector and the subscription reply carries no model
  // field, so the line shows the model the plan runs the main conversation
  // on (Free -> Muse Spark, Power/Maximum -> Muse Wonder), labelled as a
  // plan-based inference in the tooltip rather than per-turn telemetry.
  // Reuses #yy-codex-usage-meter and .yy-mum-block so widget.js minimize and
  // auto-hide rules apply seamlessly.

  const HOST_ID = 'yy-codex-usage-meter';
  const BLOCK_ID = 'yy-muse-model';
  const DISPLAY_SETTINGS_KEY = 'yyCodexUsageMeterSettings';

  const I18N = {
    zh: {
      plan: '套餐',
      inferred: '按套餐推断的主对话模型（非逐轮遥测）',
      weekly: '周额度',
      topup: '额外 tokens',
      unlimited: '不限量'
    },
    en: {
      plan: 'Plan',
      inferred: 'Main-conversation model inferred from plan (not per-turn telemetry)',
      weekly: 'Weekly quota',
      topup: 'Additional tokens',
      unlimited: 'Unlimited'
    }
  };

  function modelForPlan(plan, isPaid) {
    const p = String(plan || '').toLowerCase();
    if (p === 'power' || p === 'maximum' || isPaid === true) return 'Muse Wonder';
    if (p === 'free' || isPaid === false) return 'Muse Spark';
    return '';
  }

  function formatPlanLabel(plan, tierName) {
    const p = String(plan || '').trim().toLowerCase();
    const map = { free: 'Free', power: 'Power', maximum: 'Maximum' };
    if (map[p]) return map[p];
    return String(tierName || '').replace(/^Muse\s+/i, '').trim();
  }

  // The paid usage label carries the website's own "(2.8B tokens left)" text;
  // surface it verbatim instead of inventing a token denominator.
  function tokensLeftLabel(payload) {
    const labels = [payload?.muse?.usageRowLabel, payload?.muse?.usageRowValueLabel];
    for (const label of labels) {
      const match = String(label || '').match(/\([^)]*tokens left\)/i);
      if (match) return match[0];
    }
    return '';
  }

  function describePayload(payload, lang = 'en') {
    const t = I18N[lang] || I18N.en;
    if (!payload || payload.site !== 'muse') return null;
    const muse = payload.muse || {};
    const name = modelForPlan(payload.plan_type, muse.isPaid);
    const plan = formatPlanLabel(payload.plan_type, muse.tierName);
    const metaParts = [];
    if (plan) metaParts.push(plan);
    const tokensLeft = tokensLeftLabel(payload);
    if (tokensLeft) metaParts.push(tokensLeft);
    if (muse.unlimited) metaParts.push(t.unlimited);
    const titleParts = [
      name && `${t.inferred}: ${name}`,
      plan && `${t.plan}: ${muse.tierName || plan}`,
      muse.statusSubtitle,
      muse.topup?.valueLabel && `${t.topup}: ${muse.topup.valueLabel}`
    ].filter(Boolean);
    return { name, plan, meta: metaParts.join(' · '), title: titleParts.join('\n') };
  }

  function start() {
    if (window.__YY_MUSE_MODEL__) return;
    window.__YY_MUSE_MODEL__ = true;

    let payload = null;
    let lastError = '';
    let lastPath = '';
    let wasStreaming = false;
    let showLine = true;
    let language = 'auto';

    const lang = () => (language === 'zh' || language === 'en') ? language
      : (String(navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en');

    function isStreamingNow() {
      return Boolean(document.querySelector(
        'button[aria-label*="Stop" i], button[aria-label*="停止"], button[data-testid*="stop" i]'
      ));
    }

    function ensureStyle() {
      if (document.getElementById('yy-muse-model-style')) return;
      const style = document.createElement('style');
      style.id = 'yy-muse-model-style';
      style.textContent = `
        #${BLOCK_ID}{margin-top:6px;padding-top:6px;border-top:1px solid color-mix(in srgb,currentColor 14%,transparent);font-size:.92em;line-height:1.35;display:flex;gap:6px;align-items:baseline;flex-wrap:wrap}
        #${BLOCK_ID} .yy-mm-name{font-weight:600}
        #${BLOCK_ID} .yy-mm-meta{opacity:.7}
        #${BLOCK_ID} .yy-mm-error{color:#dc2626;word-break:break-word}`;
      document.documentElement.appendChild(style);
    }

    function render() {
      const host = document.getElementById(HOST_ID);
      let block = document.getElementById(BLOCK_ID);
      if (!host || !showLine) { block?.remove(); return; }
      ensureStyle();
      if (!block) {
        block = document.createElement('div');
        block.id = BLOCK_ID;
        block.className = 'yy-mum-block';
        const panel = host.querySelector('.yy-cum-settings-panel');
        if (panel) host.insertBefore(block, panel);
        else host.appendChild(block);
      }
      const described = describePayload(payload, lang());
      block.textContent = '';
      const add = (cls, text) => {
        const s = document.createElement('span');
        s.className = cls;
        s.textContent = text;
        block.appendChild(s);
        return s;
      };
      if (!described && lastError) {
        // No reading yet: show why, in the panel, instead of a bare '--'.
        add('yy-mm-error', lastError.length > 140 ? `${lastError.slice(0, 140)}…` : lastError);
        block.title = lastError;
        return;
      }
      add('yy-mm-name', described?.name || '--');
      if (described?.meta) add('yy-mm-meta', described.meta);
      block.title = described?.title || '';
    }

    function tick() {
      if (location.pathname !== lastPath) { lastPath = location.pathname; render(); }
      const streaming = isStreamingNow();
      if (wasStreaming && !streaming) {
        window.dispatchEvent(new CustomEvent('yy-muse-turn-finished'));
        render();
      }
      wasStreaming = streaming;
      if (!document.getElementById(BLOCK_ID) && document.getElementById(HOST_ID)) render();
    }

    try {
      chrome.storage.sync.get(DISPLAY_SETTINGS_KEY, (stored) => {
        const s = stored?.[DISPLAY_SETTINGS_KEY] || {};
        showLine = s.showModelRoute !== false;
        language = s.language || 'auto';
        render();
      });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'sync' || !(DISPLAY_SETTINGS_KEY in changes)) return;
        const s = changes[DISPLAY_SETTINGS_KEY].newValue || {};
        showLine = s.showModelRoute !== false;
        language = s.language || 'auto';
        render();
      });
    } catch {}

    window.addEventListener('yy-muse-usage-refreshed', (event) => {
      if (event?.detail?.site === 'muse') { payload = event.detail; lastError = ''; }
      render();
    });
    window.addEventListener('yy-muse-usage-error', (event) => {
      lastError = String(event?.detail?.message || '');
      render();
    });

    setInterval(tick, 1_000);
    const boot = () => tick();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
  }

  return { modelForPlan, formatPlanLabel, tokensLeftLabel, describePayload, start };
});
