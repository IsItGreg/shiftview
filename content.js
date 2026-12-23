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
  let isPeekFrame = false;
  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

  let settings = normalizeSettings(null);
  let nativePreview = false;
  let lastEditableEscapeAt = 0;

  // Top-frame modal state
  let activeModal = null;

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
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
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
      const prevActive = document.activeElement;
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText =
          'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
        (document.body || document.documentElement).appendChild(ta);
        ta.focus({ preventScroll: true });
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (prevActive && typeof prevActive.focus === 'function') {
          prevActive.focus({ preventScroll: true });
        }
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
    if (!settings.enabled || (activeModal.trusted && !settings.preserveCookies)) {
      closePeekModal();
      return;
    }
    activeModal.signIn.hidden = !activeModal.options.hidden || !settings.preserveCookies || !activeModal.canTrust || activeModal.trusted;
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
    if (activeModal) safeSendMessage({ action: 'FRAME_CMD', token: activeModal.token, cmd });
  }

  function closePeekModal(clearRules = true) {
    if (!activeModal) return;
    const modal = activeModal;
    activeModal = null;
    modal.observer.disconnect();
    clearTimeout(modal.loadTimer);
    modal.backdrop.classList.remove('open');
    modal.backdrop.classList.add('closing');
    setTimeout(() => modal.host.remove(), 140);
    if (clearRules) safeSendMessage({ action: 'CLOSE_PEEK_IFRAME', token: modal.token });
  }

  async function promotePeekModal() {
    const modal = activeModal;
    if (!modal) return;
    const response = await safeSendMessage({
      action: 'OPEN_IN_FULL_TAB', token: modal.token, scroll: modal.lastScroll,
    });
    if (activeModal === modal && response?.ok) closePeekModal(false);
  }

  function showOptions(modal, reason = 'blocked') {
    modal.manualConsent = reason === 'manual';
    modal.options.hidden = false;
    modal.title.textContent = modal.api && !modal.trusted ? 'Use your Arkham sign-in?' :
      reason === 'vercel' ? 'Use your Vercel sign-in?' :
      modal.manualConsent ? 'Use your sign-in here?' : 'This page couldn’t open here';
    const canTrust = modal.canTrust && !modal.trusted && settings.preserveCookies;
    modal.choices.hidden = !canTrust;
    modal.signIn.hidden = true;
    if (canTrust) {
      const scope = modal.api
        ? 'This preview also uses your Arkham sign-in to read data from ' + new URL(modal.api).host + '. '
        : 'Blocked previews may open in a separate window. ';
      modal.description.textContent = 'Allow ' + location.host + ' to preview ' + new URL(modal.entryUrl).host +
        ' with your sign-in? ShiftView uses the destination’s cookies and relaxes its frame restriction. ' +
        scope + 'Only approve sites you trust.';
    } else {
      modal.description.textContent = 'The site may require a separate tab. You can continue there with your regular browser session.';
    }
    modal.back.hidden = !modal.manualConsent;
    modal.options.querySelector('.full-tab').focus({ preventScroll: true });
  }

  async function navigateExistingModal(rawUrl, consent) {
    const modal = activeModal;
    if (!modal) return;
    const previous = modal.token;
    const token = generateToken();
    modal.token = token;
    modal.entryUrl = rawUrl;
    modal.ready = false;
    modal.manualConsent = false;
    modal.canTrust = false;
    modal.trusted = false;
    modal.lastScroll = null;
    modal.signIn.hidden = true;
    modal.options.hidden = true;
    clearTimeout(modal.loadTimer);
    modal.card.hidden = false;
    modal.iframe.remove();
    updateModalAddress(rawUrl, '');
    setModalLoading(true);
    const prepared = await safeSendMessage({
      action: 'PREPARE_PEEK_IFRAME', token, previous, consent, url: rawUrl, api: consent ? modal.api : undefined,
    });
    if (activeModal?.token !== token) return;
    if (!prepared?.ok) {
      closePeekModal();
      return;
    }
    modal.canTrust = prepared.canTrust;
    modal.api = prepared.api;
    modal.trusted = prepared.trusted;
    modal.signIn.hidden = !prepared.canTrust || prepared.trusted || !settings.preserveCookies;
    const frame = document.createElement('iframe');
    modal.iframe = frame;
    frame.title = 'ShiftView preview';
    frame.referrerPolicy = 'no-referrer';
    frame.name = prepared.name;
    frame.src = prepared.src;

    // Blocked navigations can also fire load. Only a reply from the
    // registered document confirms that the preview is interactive.
    modal.onFrameLoad = () => {
      if (activeModal?.token !== token || modal.ready) return;
      clearTimeout(modal.loadTimer);
      modal.loadTimer = setTimeout(async () => {
        if (activeModal?.token !== token || modal.ready) return;
        setModalLoading(false);
        if (modal.trusted) {
          const result = await safeSendMessage({ action: 'BLOCKED', token });
          if (activeModal?.token !== token || modal.ready) return;
          if (result?.ok) {
            modal.card.hidden = true;
            frame.remove();
            return;
          }
        }
        showOptions(modal);
      }, 300);
    };
    if (!modal.trusted) frame.addEventListener('load', modal.onFrameLoad);
    else modal.loadTimer = setTimeout(async () => {
      if (activeModal?.token !== token || modal.ready) return;
      const expired = await safeSendMessage({ action: 'TIMEOUT', token });
      if (expired?.ok && activeModal?.token === token && !modal.ready) {
        frame.remove();
        setModalLoading(false);
        showOptions(modal);
      }
    }, 15000);
    modal.wrap.prepend(frame);
  }

  async function openPeekModal(rawUrl) {
    if (!isTopFrame || !isExtensionAlive() || !settings.enabled) return;
    if (!document.documentElement) return;

    // If a Peek modal is already open in this tab, reuse it smoothly.
    if (activeModal) {
      await navigateExistingModal(rawUrl);
      return;
    }

    const expandHint = isMac ? '⌥⏎ or ⌥⇧E' : 'Alt+Enter or Alt+Shift+E';
    const copyHint = isMac ? '⌘⇧C' : 'Ctrl+Shift+C';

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
        [hidden] { display: none !important; }
        .sign-in, .options button {
          appearance: none;
          font-size: 12px;
          font-weight: 500;
          background: #292b31;
          border: 1px solid #41444d;
          color: #e5e7eb;
          border-radius: 7px;
          padding: 6px 10px;
          cursor: pointer;
          white-space: nowrap;
        }
        .sign-in:hover, .options button:hover { background: #3c404b; }
        .options {
          position: absolute;
          inset: 0;
          background: #141518;
          color: #f4f4f6;
          display: grid;
          align-content: center;
          justify-items: center;
          text-align: center;
          padding: 20px;
          overflow: auto;
          line-height: 1.5;
        }
        .options strong { font-size: 18px; font-weight: 600; }
        .options p {
          max-width: 410px;
          font-size: 14px;
          margin: 10px 0 20px;
          color: #b9bdc8;
          overflow-wrap: anywhere;
        }
        .options button { padding: 9px 14px; font-size: 13px; margin: 4px; }
        .options .choices p { font-size: 12px; margin: 6px 0 10px; }
        .options .once { background: #2563eb; border-color: #4381ff; color: white; }
        .options .once:hover { background: #1d4ed8; }
        .options .full-tab, .options .return { color: #aac6ff; background: transparent; border-color: transparent; }
        .options .full-tab:hover, .options .return:hover { text-decoration: underline; }
        .addr-host { overflow: hidden; max-width: 70%; text-overflow: ellipsis; }
        .frame-wrap { overflow: hidden; }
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
              <button type="button" class="sign-in" hidden title="Use your sign-in for this site">Use sign-in</button>
              <button type="button" class="icon-btn btn-copy" title="Copy URL (${copyHint})" aria-label="Copy URL">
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
            <div class="options" hidden>
              <strong></strong>
              <p></p>
              <div class="choices">
                <button type="button" class="once">Allow once</button>
                <button type="button" class="always">Always allow</button>
                <p>“Allow once” lasts until you close this preview. “Always allow” remembers this exact pair of sites on this device.</p>
              </div>
              <div>
                <button type="button" class="return">Back to preview</button>
                <button type="button" class="full-tab">Open in full tab ↗</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    const backdrop = shadow.querySelector('.peek-backdrop');
    const card = shadow.querySelector('.peek-card');
    const wrap = shadow.querySelector('.frame-wrap');
    const options = shadow.querySelector('.options');
    const signIn = shadow.querySelector('.sign-in');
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

    const observer = new MutationObserver(() => {
      if (!host.isConnected && activeModal?.host === host) closePeekModal();
    });
    activeModal = {
      host, shadow, backdrop, card, wrap, options, signIn, observer,
      iframe: document.createElement('iframe'), token: null,
      title: options.querySelector('strong'), description: options.querySelector('p'),
      choices: options.querySelector('.choices'), back: options.querySelector('.return'),
      currentUrl: rawUrl, currentTitle: '', lastScroll: null, loadingBar,
      addrBtn, addrHost, addrSep, addrDetail, copiedPill,
    };
    const modal = activeModal;
    signIn.addEventListener('click', e => {
      if (e.isTrusted && activeModal === modal) showOptions(modal, 'manual');
    });
    modal.back.addEventListener('click', () => {
      modal.manualConsent = false;
      options.hidden = true;
      applyModalSettings();
    });
    options.querySelector('.full-tab').addEventListener('click', promotePeekModal);
    for (const consent of ['once', 'always']) {
      options.querySelector('.' + consent).addEventListener('click', e => {
        if (!e.isTrusted || activeModal !== modal || options.hidden || modal.choices.hidden ||
            !settings.preserveCookies) return;
        navigateExistingModal(modal.entryUrl, consent);
      });
    }
    applyModalSettings();
    updateModalAddress(rawUrl, '');

    let copiedTimer = null;
    function flashCopied() {
      copiedPill.classList.add('visible');
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => copiedPill.classList.remove('visible'), 1300);
    }

    async function triggerCopy() {
      if (!activeModal) return;
      const ok = await copyText(activeModal.currentUrl);
      if (ok) {
        flashCopied();
      }
    }

    activeModal.triggerCopy = triggerCopy;
    activeModal.flashCopied = flashCopied;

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

    document.documentElement.appendChild(host);
    observer.observe(document.documentElement, { childList: true });
    requestAnimationFrame(() => {
      if (activeModal === modal) backdrop.classList.add('open');
    });
    await navigateExistingModal(rawUrl);
  }

  function frameEvent(type, fields) {
    return safeSendMessage({ action: 'FRAME_EVENT', type, ...fields });
  }


  // A sign-in redirect can block the canvas while leaving the manager usable.
  // Only consider Storybook's own same-origin canvas. The worker independently
  // checks for a failed child navigation before opening the manager in a window.
  function watchStorybookCanvas(allowFallback) {
    function check(canvas) {
      if (!(canvas instanceof HTMLIFrameElement) || canvas.id !== 'storybook-preview-iframe' ||
          !canvas.isConnected || canvas.hasAttribute('srcdoc') ||
          (canvas.hasAttribute('sandbox') && !canvas.sandbox.contains('allow-same-origin'))) return;
      let url;
      try { url = new URL(canvas.src); } catch { return; }
      if (url.origin !== location.origin || !url.pathname.endsWith('/iframe.html')) return;
      if (canvas.contentDocument) {
        // Keyboard events do not bubble from a focused component to its manager.
        canvas.contentWindow.addEventListener('keydown', handleKeyDownCapture, true);
        canvas.contentWindow.addEventListener('keydown', handleKeyDown);
      } else if (allowFallback) {
        frameEvent('blocked-canvas');
      }
    }
    document.addEventListener('load', event => {
      if (event.isTrusted) check(event.target);
    }, true);
    check(document.getElementById('storybook-preview-iframe'));
  }

  // Only attach after the worker checks the browser's parent/document IDs.
  async function initPeekFrameBridge() {
    if (isTopFrame || isPeekFrame) return;
    const key = window.name.startsWith(PEEK_FRAME_PREFIX) ? window.name.slice(PEEK_FRAME_PREFIX.length) : '';
    const response = await safeSendMessage({ action: 'FRAME_READY', key });
    if (!response?.ok || isPeekFrame) return;
    isPeekFrame = true;
    watchStorybookCanvas(response.trusted);
    if (response.trusted) {
      // Leave SPA handlers, downloads, shortcuts, fragments and new tabs alone.
      window.addEventListener('click', event => {
        if (!event.isTrusted || event.defaultPrevented || event.button !== 0 ||
            event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const link = event.composedPath().find(node => node instanceof HTMLAnchorElement);
        if (!link || (link.target && link.target !== '_self')) return;
        const url = findPeekableUrlFromEvent(event);
        if (!url) return;
        event.preventDefault();
        if (new URL(url).origin === location.origin) frameEvent('navigate', { url });
        else triggerOpenUrl(url);
      });
    }
    let lastReportedUrl = '';
    let lastReportedTitle = '';
    function reportInfo(force) {
      const url = window.location.href;
      const title = document.title || '';
      if (!force && url === lastReportedUrl && title === lastReportedTitle) return;
      lastReportedUrl = url;
      lastReportedTitle = title;
      frameEvent('info', { url, title });
    }
    reportInfo(true);
    function watchTitle() {
      reportInfo(false);
      if (document.head) {
        new MutationObserver(() => reportInfo(false))
          .observe(document.head, { subtree: true, childList: true, characterData: true });
      }
    }
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', watchTitle, { once: true });
    else watchTitle();
    window.addEventListener('load', () => reportInfo(false));
    window.addEventListener('popstate', () => reportInfo(false));
    window.addEventListener('hashchange', () => reportInfo(false));
    window.navigation?.addEventListener('currententrychange', () => reportInfo(false));
    let scrollTimer;
    window.addEventListener('scroll', () => {
      if (scrollTimer) return;
      scrollTimer = setTimeout(() => {
        scrollTimer = null;
        frameEvent('scroll', { x: Math.round(window.scrollX), y: Math.round(window.scrollY) });
      }, 100);
    }, { passive: true });
  }

  function triggerOpenUrl(url) {
    if (isTopFrame) openPeekModal(url);
    else safeSendMessage({ action: 'RELAY_OPEN_PEEK', url });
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
    if (nativePreview && !activeModal) {
      safeSendMessage({ action: 'WINDOW_CMD', cmd: action, scroll: { x: scrollX, y: scrollY } });
    } else if (isTopFrame) {
      if (action === 'close') closePeekModal(true);
      if (action === 'promote') promotePeekModal();
    } else if (isPeekFrame) {
      frameEvent(action);
    }
  }

  function isCopyUrlShortcut(event) {
    const primaryMod = isMac
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey;
    return (
      primaryMod &&
      event.shiftKey &&
      !event.altKey &&
      typeof event.key === 'string' &&
      event.key.toLowerCase() === 'c'
    );
  }

  function handleKeyDownCapture(event) {
    if (!isExtensionAlive() || !event.isTrusted || event.isComposing) return;
    if (isTopFrame && !activeModal && !nativePreview) return;
    if (!isTopFrame && !isPeekFrame) return;

    // Cmd+Shift+C (macOS) / Ctrl+Shift+C -> Copy preview URL (Arc/Dia muscle memory)
    if (isCopyUrlShortcut(event)) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      if (isTopFrame && activeModal) {
        activeModal.triggerCopy();
      } else if (nativePreview) {
        copyText(location.href);
      } else if (isPeekFrame) {
        // Copy right here while this frame holds user activation, then flash header badge.
        copyText(window.location.href).then((ok) => {
          dispatchPeekAction(ok ? 'copied-url' : 'copy-url');
        });
      }
    }
  }

  function handleKeyDown(event) {
    if (!isExtensionAlive() || !event.isTrusted || event.isComposing) return;
    if (isTopFrame && !activeModal && !nativePreview) return;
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
  window.addEventListener('keydown', handleKeyDownCapture, { capture: true });
  window.addEventListener('keydown', handleKeyDown, { capture: false });

  function handleFrameEvent(message) {
    const modal = activeModal;
    if (!modal || modal.token !== message.token) return;
    if (message.type === 'info') {
      if (modal.currentUrl !== message.url) modal.lastScroll = null;
      if (!modal.ready && !modal.manualConsent) {
        modal.options.hidden = true;
        applyModalSettings();
      }
      modal.ready = true;
      clearTimeout(modal.loadTimer);
      updateModalAddress(message.url, message.title);
      setModalLoading(false);
      if (message.vercelLogin && !modal.trusted && modal.canTrust && settings.preserveCookies) {
        modal.iframe.remove();
        showOptions(modal, 'vercel');
      }
    } else if (message.type === 'window-fallback' && modal.trusted) {
      clearTimeout(modal.loadTimer);
      modal.iframe.remove();
      setModalLoading(false);
      if (message.opened) modal.card.hidden = true;
      else showOptions(modal);
    } else if (message.type === 'scroll') {
      modal.lastScroll = { x: message.x, y: message.y };
    } else if (message.type === 'close') closePeekModal();
    else if (message.type === 'promote') promotePeekModal();
    else if (message.type === 'copy-url') modal.triggerCopy();
    else if (message.type === 'copied-url') modal.flashCopied();
  }

  if (isTopFrame) {
    window.addEventListener('pagehide', () => closePeekModal());
    if (isExtensionAlive()) {
      // Restore scroll position if this tab was just promoted from a Peek preview.
      safeSendMessage({ action: 'CONSUME_PROMOTED_SCROLL' }).then((res) => {
        nativePreview = Boolean(res?.native);
        if (nativePreview) watchStorybookCanvas(false);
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

        if (message.action === 'NAVIGATING' && activeModal?.token === message.token) {
          activeModal.ready = false;
          activeModal.lastScroll = null;
          updateModalAddress(message.url, '');
          setModalLoading(true);
        }
        if (message.action === 'HOST_LOADED' && activeModal?.token === message.token) activeModal.onFrameLoad();
        if (message.action === 'FRAME_EVENT') handleFrameEvent(message);
        if (message.action === 'CLOSED' && activeModal?.token === message.token) closePeekModal(false);
        if (message.action === 'OPEN_PEEK_MODAL' && message.url) {
          openPeekModal(message.url);
          sendResponse({ ok: true });
          return false;
        }

        if (message.action === 'PEEK_COMMAND') {
          if (message.command === 'promote-to-tab' && (activeModal || nativePreview)) {
            dispatchPeekAction('promote');
          } else if (message.command === 'close-preview' && (activeModal || nativePreview)) {
            dispatchPeekAction('close');
          } else if (message.command === 'copy-url') {
            if (activeModal) {
              activeModal.triggerCopy();
            } else {
              copyText(window.location.href);
            }
          }
          sendResponse({ ok: true });
          return false;
        }

        return false;
      });
    }
  } else if (isExtensionAlive()) {
    chrome.runtime.onMessage.addListener(message => {
      if (message.action === 'ATTACH_FRAME') initPeekFrameBridge();
      if (!isPeekFrame || message.action !== 'FRAME_CMD') return;
      if (message.cmd === 'back') window.history.back();
      if (message.cmd === 'forward') window.history.forward();
      if (message.cmd === 'reload') window.location.reload();
    });
    if (window.name.startsWith(PEEK_FRAME_PREFIX)) initPeekFrameBridge();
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
