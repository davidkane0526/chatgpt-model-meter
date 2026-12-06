(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof window !== 'undefined' && root === window) api.start();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // gemini.google.com model line & turn-completion detector (ISOLATED world).
  // Reuses #yy-codex-usage-meter and .yy-mum-block so widget.js minimize and
  // auto-hide rules apply seamlessly.

  const HOST_ID = 'yy-codex-usage-meter';
  const BLOCK_ID = 'yy-gemini-model';
  const DISPLAY_SETTINGS_KEY = 'yyCodexUsageMeterSettings';

  const I18N = {
    zh: {
      newChat: '新对话',
      mode: '当前模式',
      lastTurn: '上一轮使用',
      next: '下一条将使用',
      plan: '套餐',
      account: '账号'
    },
    en: {
      newChat: 'New chat',
      mode: 'Current mode',
      lastTurn: 'Last turn used',
      next: 'Next message uses',
      plan: 'Plan',
      account: 'Account'
    }
  };

  function chatIdFromPath(pathname) {
    const p = String(pathname || '').replace(/^\/u\/\d+(?=\/|$)/, '');
    const m = p.match(/^\/app\/([0-9a-f]{8,})(?:\/|$)/i)
      || p.match(/^\/gem\/[^/]+\/([0-9a-f]{8,})(?:\/|$)/i);
    return m ? m[1] : '';
  }

  function accountIndexFromPath(pathname) {
    const m = String(pathname || '').match(/^\/u\/(\d+)(?:\/|$)/);
    return m ? Number(m[1]) : 0;
  }

  function cleanModelLabel(raw) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    return s.slice(0, 48);
  }

  function formatPlanLabel(plan) {
    const p = String(plan || '').trim().toLowerCase();
    if (!p) return '';
    const map = { free: 'Free', plus: 'Plus', pro: 'Pro', ultra: 'Ultra', work: 'Workspace' };
    return map[p] || plan;
  }

  function start() {
    if (window.__YY_GEMINI_MODEL__) return;
    window.__YY_GEMINI_MODEL__ = true;

    let lastPath = '';
    let chatId = '';
    let lastTurnModel = '';
    let activeTurnModel = '';
    let lastUi = '';
    let planType = '';
    let wasStreaming = false;
    let showLine = true;
    let language = 'auto';

    const lang = () => (language === 'zh' || language === 'en') ? language
      : (String(navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en');
    const t = (k) => (I18N[lang()] || I18N.en)[k] ?? k;

    function selectorLabel() {
      const primary = document.querySelector('[data-test-id="bard-mode-menu-button"] .picker-primary-text');
      if (primary?.textContent) return cleanModelLabel(primary.textContent);
      const btn = document.querySelector('[data-test-id="bard-mode-menu-button"], bard-mode-switcher button');
      if (btn) {
        const firstLine = String(btn.innerText || btn.textContent || '').split('\n')[0];
        return cleanModelLabel(firstLine);
      }
      return '';
    }

    function domPlanLabel() {
      const tier = document.querySelector('.mavatar-tier-label')?.textContent?.trim() || '';
      if (tier) return tier;
      if (document.querySelector('.mavatar-enterprise-label')) return 'Workspace';
      return '';
    }

    function isStreamingNow() {
      return Boolean(
        document.querySelector(
          'button.stop, button[aria-label*="Stop" i], button[aria-label*="停止"], mat-icon[fonticon="stop"]'
        )
      );
    }

    function ensureStyle() {
      if (document.getElementById('yy-gemini-model-style')) return;
      const style = document.createElement('style');
      style.id = 'yy-gemini-model-style';
      style.textContent = `
        #${BLOCK_ID}{margin-top:6px;padding-top:6px;border-top:1px solid color-mix(in srgb,currentColor 14%,transparent);font-size:.92em;line-height:1.35;display:flex;gap:6px;align-items:baseline;flex-wrap:wrap}
        #${BLOCK_ID} .yy-gm-name{font-weight:600}
        #${BLOCK_ID} .yy-gm-meta{opacity:.7}
        #${BLOCK_ID} .yy-gm-warn{color:#d97706}`;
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

      const ui = selectorLabel();
      const plan = formatPlanLabel(planType || domPlanLabel());
      const acctIdx = accountIndexFromPath(location.pathname);

      block.textContent = '';
      const add = (cls, text) => {
        const s = document.createElement('span');
        s.className = cls;
        s.textContent = text;
        block.appendChild(s);
        return s;
      };

      const baseModel = lastTurnModel || ui || '--';
      add('yy-gm-name', baseModel);

      const metaParts = [];
      if (plan) metaParts.push(plan);
      if (acctIdx > 0) metaParts.push(`/u/${acctIdx}`);
      if (!chatId && !lastTurnModel) metaParts.push(t('newChat'));
      if (metaParts.length) add('yy-gm-meta', metaParts.join(' · '));

      if (lastTurnModel && ui && ui.toLowerCase() !== lastTurnModel.toLowerCase()) {
        add('yy-gm-warn', `→ ${ui}`);
      }

      block.title = [
        lastTurnModel ? `${t('lastTurn')}: ${lastTurnModel}` : (ui && `${t('mode')}: ${ui}`),
        lastTurnModel && ui && ui !== lastTurnModel ? `${t('next')}: ${ui}` : '',
        plan ? `${t('plan')}: ${plan}` : '',
        acctIdx > 0 ? `${t('account')}: /u/${acctIdx}` : ''
      ].filter(Boolean).join('\n');
    }

    function tick() {
      if (location.pathname !== lastPath) {
        lastPath = location.pathname;
        chatId = chatIdFromPath(lastPath);
        lastTurnModel = '';
        activeTurnModel = '';
        render();
      }
      const ui = selectorLabel();
      const streaming = isStreamingNow();
      if (!wasStreaming && streaming) {
        activeTurnModel = ui || activeTurnModel;
      } else if (wasStreaming && !streaming) {
        if (activeTurnModel) lastTurnModel = activeTurnModel;
        activeTurnModel = '';
        window.dispatchEvent(new CustomEvent('yy-gemini-turn-finished'));
        render();
      }
      wasStreaming = streaming;

      if (ui !== lastUi || (!document.getElementById(BLOCK_ID) && document.getElementById(HOST_ID))) {
        lastUi = ui;
        render();
      }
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

    window.addEventListener('yy-gemini-usage-refreshed', (e) => {
      if (e?.detail?.plan_type) planType = e.detail.plan_type;
      render();
    });

    setInterval(tick, 1_000);
    const boot = () => tick();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
  }

  return { chatIdFromPath, accountIndexFromPath, cleanModelLabel, formatPlanLabel, start };
});
