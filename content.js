(function () {
  'use strict';

  const {
    STORAGE_KEYS,
    SIZE_PRESETS,
    normalizeSettings,
    matchesClickTrigger,
    getPreviewableUrl,
    formatDisplayAddress,
  } = globalThis.ShiftViewShared;

  const PEEK_FRAME_PREFIX = '__shiftview_modal_frame__:';
  const isTopFrame = window === window.top;
  const isPeekFrame = !isTopFrame && typeof window.name === 'string' && window.name.startsWith(PEEK_FRAME_PREFIX);
  const peekFrameToken = isPeekFrame ? window.name.slice(PEEK_FRAME_PREFIX.length) : null;
  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

  let settings = normalizeSettings(null);
  let lastEditableEscapeAt = 0;

  // Top-frame modal state
  let activeModal = null; // { host, shadow, backdrop, card, iframe, token, currentUrl, currentTitle, lastHost, loadingBar, addrHost, addrSep, addrDetail, copyBtn, copyIcon }

  function isExtensionAlive() {
    return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
  }

  function safeSendMessage(payload) {
    if (!isExtensionAlive()) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function loadSettings() {
    if (!isExtensionAlive() || !chrome.storage?.sync) return;
    chrome.storage.sync.get(STORAGE_KEYS.SETTINGS, (data) => {
      if (chrome.runtime.lastError) return;
      settings = normalizeSettings(data?.[STORAGE_KEYS.SETTINGS]);
      applyModalSettings();
    });
  }

  function generateToken() {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function getAnchorFromNode(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
    const tag = node.localName;
    if (tag !== 'a' && tag !== 'area') return null;

    const rawHref =
      node.getAttribute('href') ||
      node.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
      '';
    if (!rawHref) return null;

    const resolvedHref =
      typeof node.href === 'string'
        ? node.href
        : node.href && typeof node.href.baseVal === 'string'
          ? node.href.baseVal
          : rawHref;

    return {
      rawHref,
      resolvedHref,
      hasDownloadAttr: node.hasAttribute('download'),
    };
  }

  function findPeekableUrlFromEvent(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (let i = 0; i < path.length; i++) {
      const candidate = getAnchorFromNode(path[i]);
      if (candidate) {
        return getPreviewableUrl(
          candidate.rawHref,
          candidate.resolvedHref,
          window.location.href,
          candidate.hasDownloadAttr
        );
      }
    }

    let el = event.target instanceof Element ? event.target : event.target?.parentElement;
    while (el) {
      const candidate = getAnchorFromNode(el);
      if (candidate) {
        return getPreviewableUrl(
          candidate.rawHref,
          candidate.resolvedHref,
          window.location.href,
          candidate.hasDownloadAttr
        );
      }
      el = el.parentElement;
    }

    return null;
  }

  function getDeepActiveElement() {
    let active = document.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active;
  }

  function isEditableElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return !el.disabled && !el.readOnly;
    }
    if (el.isContentEditable) return true;
    const role = el.getAttribute && el.getAttribute('role');
    return role === 'textbox' || role === 'searchbox' || role === 'combobox';
  }

  function isEditableEvent(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (let i = 0; i < path.length; i++) {
      if (isEditableElement(path[i])) return true;
    }
    return isEditableElement(getDeepActiveElement());
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.pointerEvents = 'none';
        (document.body || document.documentElement).appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch {
        return false;
      }
    }
  }

  // =========================================================================
  // Top-Frame In-Tab Peek Modal (blurred backdrop + rounded card + iframe)
  // =========================================================================

  function applyModalSettings() {
    if (!activeModal) return;
    const preset = SIZE_PRESETS[settings.sizePreset] || SIZE_PRESETS.balanced;
    activeModal.card.style.width = `min(${preset.widthVw}vw, ${preset.maxWidthPx}px)`;
    activeModal.card.style.height = `min(${preset.heightVh}vh, ${preset.maxHeightPx}px)`;
    activeModal.backdrop.classList.toggle('no-blur', !settings.blurBackdrop);
  }

  function updateModalAddress(url, title) {
    if (!activeModal) return;
    activeModal.currentUrl = url || activeModal.currentUrl;
    if (typeof title === 'string') {
      activeModal.currentTitle = title;
    }

    const { host, detail } = formatDisplayAddress(activeModal.currentUrl, activeModal.currentTitle);
    activeModal.addrHost.textContent = host;
    activeModal.addrDetail.textContent = detail;
    activeModal.addrSep.style.display = detail ? '' : 'none';
    activeModal.addrBtn.title = `${activeModal.currentUrl} (click to copy)`;
  }

  function setModalLoading(isLoading) {
    if (!activeModal) return;
    activeModal.loadingBar.classList.toggle('loading', Boolean(isLoading));
  }

  function sendFrameCmd(cmd) {
    if (!activeModal || !activeModal.iframe.contentWindow) return;
    activeModal.iframe.contentWindow.postMessage(
      { type: 'PEEK_FRAME_CMD', token: activeModal.token, cmd },
      '*'
    );
  }

  function closePeekModal(clearRules = true) {
    if (!activeModal) return;
    const modal = activeModal;
    activeModal = null;

    modal.backdrop.classList.remove('open');
    modal.backdrop.classList.add('closing');

    setTimeout(() => {
      modal.host.remove();
    }, 140);

    if (clearRules) {
      safeSendMessage({ action: 'CLOSE_PEEK_IFRAME' });
    }
  }

  async function promotePeekModal() {
    if (!activeModal) return;
    const url = activeModal.currentUrl;
    const scroll = activeModal.lastScroll || null;
    closePeekModal(false);
    await safeSendMessage({ action: 'OPEN_IN_FULL_TAB', url, scroll });
  }

  async function navigateExistingModal(rawUrl) {
    if (!activeModal) return;
    const prepared = await safeSendMessage({
      action: 'PREPARE_PEEK_IFRAME',
      url: rawUrl,
      pageUrl: window.location.href,
    });
    const finalUrl = prepared?.url || rawUrl;
    if (!activeModal) return;

    activeModal.currentTitle = '';
    try {
      activeModal.lastHost = new URL(finalUrl).hostname.toLowerCase();
    } catch {
      activeModal.lastHost = '';
    }
    updateModalAddress(finalUrl, '');
    setModalLoading(true);
    activeModal.iframe.src = finalUrl;
  }

  async function openPeekModal(rawUrl) {
    if (!isTopFrame || !isExtensionAlive()) return;
    if (!document.documentElement) return;

    // If a Peek modal is already open in this tab, reuse it smoothly.
    if (activeModal) {
      await navigateExistingModal(rawUrl);
      return;
    }

    const token = generateToken();
    const expandHint = isMac ? '⌥⏎ or ⌥⇧E' : 'Alt+Enter or Alt+Shift+E';

    // Prepare session DNR rules BEFORE creating/loading the iframe so the very first request
    // bypasses X-Frame-Options/CSP and carries cross-site session cookies.
    const preparePromise = safeSendMessage({
      action: 'PREPARE_PEEK_IFRAME',
      url: rawUrl,
      pageUrl: window.location.href,
    });

    const host = document.createElement('div');
    host.id = 'shiftview-extension-modal-host';
    host.style.cssText =
      'position:fixed !important;inset:0 !important;width:100vw !important;height:100vh !important;z-index:2147483647 !important;margin:0 !important;padding:0 !important;border:0 !important;display:block !important;pointer-events:auto !important;';

    const shadow = host.attachShadow({ mode: 'closed' });

    shadow.innerHTML = `
      <style>
        .peek-backdrop,
        .peek-backdrop * {
          box-sizing: border-box;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
          -webkit-font-smoothing: antialiased;
          -moz-osx-font-smoothing: grayscale;
        }

        .peek-backdrop {
          position: fixed;
          inset: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 20px;
          background: rgba(10, 12, 16, 0.36);
          backdrop-filter: blur(8px);
          -webkit-backdrop-filter: blur(8px);
          opacity: 0;
          transition: opacity 150ms cubic-bezier(0.2, 0, 0, 1);
          user-select: none;
        }

        .peek-backdrop.no-blur {
          backdrop-filter: none;
          -webkit-backdrop-filter: none;
          background: rgba(10, 12, 16, 0.46);
        }

        .peek-backdrop.open {
          opacity: 1;
        }

        .peek-backdrop.closing {
          opacity: 0;
          pointer-events: none;
        }

        .peek-card {
          position: relative;
          display: flex;
          flex-direction: column;
          min-width: 360px;
          min-height: 320px;
          background: #141518;
          border-radius: 14px;
          border: 1px solid rgba(255, 255, 255, 0.13);
          box-shadow:
            0 28px 80px rgba(0, 0, 0, 0.48),
            0 8px 24px rgba(0, 0, 0, 0.28),
            0 0 0 1px rgba(0, 0, 0, 0.25);
          overflow: hidden;
          transform: scale(0.97) translateY(6px);
          transition: transform 160ms cubic-bezier(0.2, 0.9, 0.3, 1);
        }

        .peek-backdrop.open .peek-card {
          transform: scale(1) translateY(0);
        }

        .peek-backdrop.closing .peek-card {
          transform: scale(0.98) translateY(4px);
        }

        .peek-header {
          height: 40px;
          flex-shrink: 0;
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 0 10px;
          background: #141518;
          border-bottom: 1px solid rgba(255, 255, 255, 0.08);
          color: #e5e7eb;
          font-size: 12.5px;
          line-height: 1;
        }

        .nav-group,
        .action-group {
          display: inline-flex;
          align-items: center;
          gap: 2px;
          flex-shrink: 0;
        }

        .icon-btn {
          appearance: none;
          border: none;
          background: transparent;
          color: #9ca3af;
          width: 28px;
          height: 28px;
          padding: 0;
          border-radius: 7px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          transition: background 110ms ease, color 110ms ease;
        }

        .icon-btn:hover {
          background: rgba(255, 255, 255, 0.09);
          color: #f9fafb;
        }

        .icon-btn:active {
          background: rgba(255, 255, 255, 0.15);
        }

        .icon-btn:focus-visible {
          outline: 2px solid #60a5fa;
          outline-offset: -1px;
        }

        .icon-btn.btn-close:hover {
          background: rgba(239, 68, 68, 0.22);
          color: #fecaca;
        }

        .icon-btn svg {
          width: 15px;
          height: 15px;
          display: block;
        }

        .addr-btn {
          appearance: none;
          border: none;
          background: transparent;
          flex: 1;
          min-width: 0;
          height: 28px;
          padding: 0 8px;
          border-radius: 7px;
          display: flex;
          align-items: center;
          gap: 6px;
          cursor: pointer;
          text-align: left;
          color: #e5e7eb;
          font-size: 12.5px;
          transition: background 110ms ease;
        }

        .addr-btn:hover {
          background: rgba(255, 255, 255, 0.06);
        }

        .addr-host {
          color: #e5e7eb;
          font-weight: 500;
          white-space: nowrap;
          flex-shrink: 0;
        }

        .addr-sep {
          color: #525866;
          flex-shrink: 0;
        }

        .addr-detail {
          color: #8b92a2;
          font-weight: 400;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .copied-pill {
          margin-left: auto;
          font-size: 11px;
          font-weight: 500;
          color: #86efac;
          background: rgba(34, 197, 94, 0.15);
          padding: 3px 7px;
          border-radius: 999px;
          flex-shrink: 0;
          display: none;
        }

        .copied-pill.visible {
          display: inline-block;
        }

        .loading-track {
          position: relative;
          height: 2px;
          width: 100%;
          background: transparent;
          overflow: hidden;
          flex-shrink: 0;
        }

        .loading-bar {
          position: absolute;
          inset: 0;
          width: 45%;
          background: linear-gradient(90deg, transparent, #60a5fa, transparent);
          opacity: 0;
          transform: translateX(-100%);
        }

        .loading-bar.loading {
          opacity: 1;
          animation: peek-indeterminate 1.1s ease-in-out infinite;
        }

        @keyframes peek-indeterminate {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(260%); }
        }

        .frame-wrap {
          position: relative;
          flex: 1;
          width: 100%;
          background: #ffffff;
        }

        iframe {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          border: 0;
          display: block;
          background: #ffffff;
        }
      </style>

      <div class="peek-backdrop" role="dialog" aria-modal="true" aria-label="ShiftView preview">
        <div class="peek-card">
          <div class="peek-header">
            <div class="nav-group">
              <button type="button" class="icon-btn btn-back" title="Back" aria-label="Back">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M10 3.5L5.5 8L10 12.5"/>
                </svg>
              </button>
              <button type="button" class="icon-btn btn-forward" title="Forward" aria-label="Forward">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M6 3.5L10.5 8L6 12.5"/>
                </svg>
              </button>
              <button type="button" class="icon-btn btn-reload" title="Reload" aria-label="Reload">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M13 8a5 5 0 1 1-1.35-3.42"/>
                  <path d="M13 3.2v2.6h-2.6"/>
                </svg>
              </button>
            </div>

            <button type="button" class="addr-btn" title="Copy URL">
              <span class="addr-host"></span>
              <span class="addr-sep">/</span>
              <span class="addr-detail"></span>
              <span class="copied-pill">Copied</span>
            </button>

            <div class="action-group">
              <button type="button" class="icon-btn btn-copy" title="Copy URL" aria-label="Copy URL">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/>
                  <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9A1.5 1.5 0 0 0 3.5 10.5H5.5"/>
                </svg>
              </button>
              <button type="button" class="icon-btn btn-promote" title="Open in full tab (${expandHint})" aria-label="Open in full tab">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9.5 2.5H13.5V6.5"/>
                  <path d="M13.5 2.5L8.75 7.25"/>
                  <path d="M6.5 13.5H2.5V9.5"/>
                  <path d="M2.5 13.5L7.25 8.75"/>
                </svg>
              </button>
              <button type="button" class="icon-btn btn-close" title="Close (Esc)" aria-label="Close">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round">
                  <path d="M4.2 4.2L11.8 11.8"/>
                  <path d="M11.8 4.2L4.2 11.8"/>
                </svg>
              </button>
            </div>
          </div>

          <div class="loading-track"><div class="loading-bar loading"></div></div>

          <div class="frame-wrap">
            <iframe
              allow="clipboard-read; clipboard-write; fullscreen; autoplay"
              referrerpolicy="no-referrer-when-downgrade"
            ></iframe>
          </div>
        </div>
      </div>
    `;

    const backdrop = shadow.querySelector('.peek-backdrop');
    const card = shadow.querySelector('.peek-card');
    const iframe = shadow.querySelector('iframe');
    const loadingBar = shadow.querySelector('.loading-bar');
    const addrBtn = shadow.querySelector('.addr-btn');
    const addrHost = shadow.querySelector('.addr-host');
    const addrSep = shadow.querySelector('.addr-sep');
    const addrDetail = shadow.querySelector('.addr-detail');
    const copiedPill = shadow.querySelector('.copied-pill');
    const btnBack = shadow.querySelector('.btn-back');
    const btnForward = shadow.querySelector('.btn-forward');
    const btnReload = shadow.querySelector('.btn-reload');
    const btnCopy = shadow.querySelector('.btn-copy');
    const btnPromote = shadow.querySelector('.btn-promote');
    const btnClose = shadow.querySelector('.btn-close');

    iframe.name = `${PEEK_FRAME_PREFIX}${token}`;

    activeModal = {
      host,
      shadow,
      backdrop,
      card,
      iframe,
      token,
      currentUrl: rawUrl,
      currentTitle: '',
      lastHost: '',
      lastScroll: null,
      loadingBar,
      addrBtn,
      addrHost,
      addrSep,
      addrDetail,
      copiedPill,
    };

    try {
      activeModal.lastHost = new URL(rawUrl).hostname.toLowerCase();
    } catch {
      activeModal.lastHost = '';
    }

    applyModalSettings();
    updateModalAddress(rawUrl, '');

    let copiedTimer = null;
    async function triggerCopy() {
      if (!activeModal) return;
      const ok = await copyText(activeModal.currentUrl);
      if (ok) {
        copiedPill.classList.add('visible');
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => copiedPill.classList.remove('visible'), 1300);
      }
    }

    // Dismiss when clicking the blurred background outside the modal card
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop && settings.clickBackdropToClose) {
        e.preventDefault();
        closePeekModal(true);
      }
    });

    // Absorb scroll wheel over the blurred backdrop so the page behind stays put
    backdrop.addEventListener(
      'wheel',
      (e) => {
        if (e.target === backdrop) {
          e.preventDefault();
        }
      },
      { passive: false }
    );

    btnBack.addEventListener('click', () => sendFrameCmd('back'));
    btnForward.addEventListener('click', () => sendFrameCmd('forward'));
    btnReload.addEventListener('click', () => {
      setModalLoading(true);
      sendFrameCmd('reload');
    });
    addrBtn.addEventListener('click', triggerCopy);
    btnCopy.addEventListener('click', triggerCopy);
    btnPromote.addEventListener('click', () => promotePeekModal());
    btnClose.addEventListener('click', () => closePeekModal(true));

    iframe.addEventListener('load', () => {
      setModalLoading(false);
    });

    document.documentElement.appendChild(host);
    requestAnimationFrame(() => {
      if (activeModal && activeModal.backdrop === backdrop) {
        backdrop.classList.add('open');
      }
    });

    const prepared = await preparePromise;
    if (!activeModal || activeModal.token !== token) return;

    const finalUrl = prepared?.url || rawUrl;
    try {
      activeModal.lastHost = new URL(finalUrl).hostname.toLowerCase();
    } catch {
      activeModal.lastHost = '';
    }
    updateModalAddress(finalUrl, '');
    iframe.src = finalUrl;
  }

  // =========================================================================
  // Peek Iframe Bridge (runs ONLY inside our Peek modal's iframe)
  // =========================================================================

  function initPeekFrameBridge() {
    if (!isPeekFrame || !peekFrameToken) return;

    let lastReportedUrl = '';
    let lastReportedTitle = '';

    function reportInfo(force) {
      const url = window.location.href;
      const title = document.title || '';
      if (!force && url === lastReportedUrl && title === lastReportedTitle) return;
      lastReportedUrl = url;
      lastReportedTitle = title;

      try {
        window.top.postMessage(
          {
            type: 'PEEK_FRAME_INFO',
            token: peekFrameToken,
            url,
            title,
          },
          '*'
        );
      } catch {
        // Ignore cross-window errors if top frame closed
      }
    }

    reportInfo(true);

    window.addEventListener('DOMContentLoaded', () => {
      reportInfo(true);
      const target = document.head || document.documentElement;
      if (target && typeof MutationObserver !== 'undefined') {
        const observer = new MutationObserver(() => reportInfo(false));
        observer.observe(target, { subtree: true, childList: true, characterData: true });
      }
    });

    window.addEventListener('load', () => reportInfo(true));
    window.addEventListener('popstate', () => reportInfo(false));
    window.addEventListener('hashchange', () => reportInfo(false));

    // Report scroll position (throttled) so promoting to a full tab preserves scroll location.
    let scrollTimer = null;
    window.addEventListener(
      'scroll',
      () => {
        if (scrollTimer) return;
        scrollTimer = setTimeout(() => {
          scrollTimer = null;
          try {
            window.top.postMessage(
              {
                type: 'PEEK_FRAME_SCROLL',
                token: peekFrameToken,
                scrollX: Math.round(window.scrollX || 0),
                scrollY: Math.round(window.scrollY || 0),
              },
              '*'
            );
          } catch {
            // Ignore
          }
        }, 120);
      },
      { passive: true }
    );

    // Catch client-side SPA navigations (Next.js / Vercel / React Router) without monkeypatching page code.
    window.addEventListener(
      'click',
      () => {
        setTimeout(() => reportInfo(false), 120);
        setTimeout(() => reportInfo(false), 500);
      },
      { capture: true }
    );

    // Handle Back / Forward / Reload commands sent from the modal header
    window.addEventListener('message', (event) => {
      if (event.source !== window.top) return;
      const data = event.data;
      if (!data || data.type !== 'PEEK_FRAME_CMD' || data.token !== peekFrameToken) return;

      if (data.cmd === 'back') {
        window.history.back();
      } else if (data.cmd === 'forward') {
        window.history.forward();
      } else if (data.cmd === 'reload') {
        window.location.reload();
      }
    });
  }

  // =========================================================================
  // Link Click Interception & Keyboard Shortcuts
  // =========================================================================

  function triggerOpenUrl(url) {
    if (isTopFrame) {
      openPeekModal(url);
    } else if (isPeekFrame) {
      try {
        window.top.postMessage(
          { type: 'PEEK_FRAME_ACTION', token: peekFrameToken, action: 'navigate', url },
          '*'
        );
      } catch {
        // Ignore
      }
    } else {
      safeSendMessage({ action: 'RELAY_OPEN_PEEK', url });
    }
  }

  function handleMouseDown(event) {
    if (!isExtensionAlive() || !event.isTrusted) return;
    if (!matchesClickTrigger(event, settings)) return;

    const url = findPeekableUrlFromEvent(event);
    if (!url) return;

    // Prevent Shift+Click accidental text selection or Middle Click autoscroll.
    event.preventDefault();
  }

  function handleClick(event) {
    if (!isExtensionAlive() || !event.isTrusted) return;
    if (event.button !== 0) return;
    if (!matchesClickTrigger(event, settings)) return;

    const url = findPeekableUrlFromEvent(event);
    if (!url) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    triggerOpenUrl(url);
  }

  function handleAuxClick(event) {
    if (!isExtensionAlive() || !event.isTrusted) return;
    if (event.button !== 1) return;
    if (!matchesClickTrigger(event, settings)) return;

    const url = findPeekableUrlFromEvent(event);
    if (!url) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    triggerOpenUrl(url);
  }

  function dispatchPeekAction(action) {
    if (isTopFrame) {
      if (action === 'close') closePeekModal(true);
      if (action === 'promote') promotePeekModal();
    } else if (isPeekFrame) {
      try {
        window.top.postMessage(
          { type: 'PEEK_FRAME_ACTION', token: peekFrameToken, action },
          '*'
        );
      } catch {
        // Ignore
      }
    }
  }

  function handleKeyDown(event) {
    if (!isExtensionAlive() || event.isComposing) return;
    if (isTopFrame && !activeModal) return;
    if (!isTopFrame && !isPeekFrame) return;

    // Option/Alt + Enter -> Open in full tab (when not typing in an input)
    if (
      event.key === 'Enter' &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !isEditableEvent(event)
    ) {
      event.preventDefault();
      event.stopPropagation();
      dispatchPeekAction('promote');
      return;
    }

    // Escape -> Close Peek modal
    if (
      event.key === 'Escape' &&
      settings.escapeToClose &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      if (event.defaultPrevented) return;

      if (isEditableEvent(event)) {
        const now = Date.now();
        if (now - lastEditableEscapeAt <= 600) {
          lastEditableEscapeAt = 0;
          event.preventDefault();
          dispatchPeekAction('close');
        } else {
          lastEditableEscapeAt = now;
        }
        return;
      }

      event.preventDefault();
      dispatchPeekAction('close');
    }
  }

  window.addEventListener('mousedown', handleMouseDown, { capture: true });
  window.addEventListener('click', handleClick, { capture: true });
  window.addEventListener('auxclick', handleAuxClick, { capture: true });
  window.addEventListener('keydown', handleKeyDown, { capture: false });

  // Top-frame listeners for iframe bridge messages & extension commands
  if (isTopFrame) {
    window.addEventListener('message', (event) => {
      if (!activeModal || event.source !== activeModal.iframe.contentWindow) return;
      const data = event.data;
      if (!data || data.token !== activeModal.token) return;

      if (data.type === 'PEEK_FRAME_INFO') {
        activeModal.lastScroll = null;
        updateModalAddress(data.url, data.title);
        setModalLoading(false);

        // If the Peek iframe navigated to a new host, refresh cookie rules for that host too.
        try {
          const nextHost = new URL(data.url).hostname.toLowerCase();
          if (nextHost && nextHost !== activeModal.lastHost) {
            activeModal.lastHost = nextHost;
            safeSendMessage({
              action: 'PEEK_FRAME_NAVIGATED',
              url: data.url,
              pageUrl: window.location.href,
            });
          }
        } catch {
          // Ignore malformed URLs
        }
      } else if (data.type === 'PEEK_FRAME_SCROLL') {
        activeModal.lastScroll = {
          x: Number(data.scrollX) || 0,
          y: Number(data.scrollY) || 0,
        };
      } else if (data.type === 'PEEK_FRAME_ACTION') {
        if (data.action === 'close') {
          closePeekModal(true);
        } else if (data.action === 'promote') {
          promotePeekModal();
        } else if (data.action === 'navigate' && data.url) {
          navigateExistingModal(data.url);
        }
      }
    });

    if (isExtensionAlive()) {
      // Restore scroll position if this tab was just promoted from a Peek preview.
      safeSendMessage({ action: 'CONSUME_PROMOTED_SCROLL' }).then((res) => {
        if (!res || !res.scroll || (res.scroll.x === 0 && res.scroll.y === 0)) return;
        const { x, y } = res.scroll;
        const applyScroll = () => window.scrollTo(x, y);
        if (document.readyState === 'complete') {
          applyScroll();
        } else {
          window.addEventListener('DOMContentLoaded', applyScroll, { once: true });
          window.addEventListener('load', applyScroll, { once: true });
        }
      });

      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || typeof message !== 'object') return false;

        if (message.action === 'OPEN_PEEK_MODAL' && message.url) {
          openPeekModal(message.url);
          sendResponse({ ok: true });
          return false;
        }

        if (message.action === 'PEEK_COMMAND') {
          if (message.command === 'promote-to-tab' && activeModal) {
            promotePeekModal();
          } else if (message.command === 'close-preview' && activeModal) {
            closePeekModal(true);
          }
          sendResponse({ ok: true });
          return false;
        }

        return false;
      });
    }
  } else if (isPeekFrame) {
    initPeekFrameBridge();
  }

  loadSettings();

  if (isExtensionAlive() && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'sync' && changes[STORAGE_KEYS.SETTINGS]) {
        settings = normalizeSettings(changes[STORAGE_KEYS.SETTINGS].newValue);
        applyModalSettings();
      }
    });
  }
})();
