(function (root) {
  'use strict';

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    modifiers: Object.freeze({
      shift: true,
      alt: false,
      ctrl: false,
      meta: false,
    }),
    middleClick: false,
    sizePreset: 'balanced', // 'compact' | 'balanced' | 'large'
    clickBackdropToClose: true,
    blurBackdrop: true,
    escapeToClose: true,
    preserveCookies: true,
  });

  const SIZE_PRESETS = Object.freeze({
    compact: Object.freeze({ widthVw: 74, heightVh: 80, maxWidthPx: 1080, maxHeightPx: 840 }),
    balanced: Object.freeze({ widthVw: 84, heightVh: 86, maxWidthPx: 1320, maxHeightPx: 940 }),
    large: Object.freeze({ widthVw: 92, heightVh: 92, maxWidthPx: 1580, maxHeightPx: 1080 }),
  });

  const STORAGE_KEYS = Object.freeze({
    SETTINGS: 'shiftViewSettings',
    TRUSTED: 'shiftViewTrustedPairs',
  });

  function hasAnyModifier(modifiers) {
    if (!modifiers || typeof modifiers !== 'object') return false;
    return Boolean(modifiers.shift || modifiers.alt || modifiers.ctrl || modifiers.meta);
  }

  function normalizeSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawMods = src.modifiers && typeof src.modifiers === 'object' ? src.modifiers : {};
    const modifiers = {
      shift: typeof rawMods.shift === 'boolean' ? rawMods.shift : DEFAULT_SETTINGS.modifiers.shift,
      alt: typeof rawMods.alt === 'boolean' ? rawMods.alt : DEFAULT_SETTINGS.modifiers.alt,
      ctrl: typeof rawMods.ctrl === 'boolean' ? rawMods.ctrl : DEFAULT_SETTINGS.modifiers.ctrl,
      meta: typeof rawMods.meta === 'boolean' ? rawMods.meta : DEFAULT_SETTINGS.modifiers.meta,
    };

    const middleClick =
      typeof src.middleClick === 'boolean' ? src.middleClick : DEFAULT_SETTINGS.middleClick;

    if (!hasAnyModifier(modifiers) && !middleClick) {
      modifiers.shift = true;
    }

    const sizePreset = Object.prototype.hasOwnProperty.call(SIZE_PRESETS, src.sizePreset)
      ? src.sizePreset
      : DEFAULT_SETTINGS.sizePreset;

    return {
      enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_SETTINGS.enabled,
      modifiers,
      middleClick,
      sizePreset,
      clickBackdropToClose:
        typeof src.clickBackdropToClose === 'boolean'
          ? src.clickBackdropToClose
          : DEFAULT_SETTINGS.clickBackdropToClose,
      blurBackdrop:
        typeof src.blurBackdrop === 'boolean' ? src.blurBackdrop : DEFAULT_SETTINGS.blurBackdrop,
      escapeToClose:
        typeof src.escapeToClose === 'boolean' ? src.escapeToClose : DEFAULT_SETTINGS.escapeToClose,
      preserveCookies:
        typeof src.preserveCookies === 'boolean'
          ? src.preserveCookies
          : DEFAULT_SETTINGS.preserveCookies,
    };
  }

  function matchesClickTrigger(event, settings) {
    if (!settings || !settings.enabled || !event) return false;

    const isLeftClick = event.button === 0;
    const isMiddleClick = event.button === 1;

    if (isMiddleClick) {
      return Boolean(
        settings.middleClick &&
          !event.shiftKey &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey
      );
    }

    if (!isLeftClick) return false;

    const mods = settings.modifiers;
    if (!hasAnyModifier(mods)) return false;

    return (
      Boolean(event.shiftKey) === Boolean(mods.shift) &&
      Boolean(event.altKey) === Boolean(mods.alt) &&
      Boolean(event.ctrlKey) === Boolean(mods.ctrl) &&
      Boolean(event.metaKey) === Boolean(mods.meta)
    );
  }

  /**
   * Unwraps common safe-redirect wrapper URLs (e.g. Gmail's google.com/url?q=...)
   * so the target destination loads directly with its cookies ready.
   */
  function unwrapRedirectUrl(urlString) {
    try {
      const parsed = new URL(urlString);
      const host = parsed.hostname.toLowerCase();

      // Google / Gmail safe redirector: https://www.google.com/url?q=https://...
      if ((host === 'www.google.com' || host === 'google.com') && parsed.pathname === '/url') {
        const inner = parsed.searchParams.get('q') || parsed.searchParams.get('url');
        if (inner && /^https?:\/\//i.test(inner)) {
          return new URL(inner).href;
        }
      }

      // Slack redirector: https://slack-redir.net/link?url=https://...
      if (host === 'slack-redir.net' && parsed.pathname === '/link') {
        const inner = parsed.searchParams.get('url');
        if (inner && /^https?:\/\//i.test(inner)) {
          return new URL(inner).href;
        }
      }

      return parsed.href;
    } catch {
      return urlString;
    }
  }

  function getPeekableUrl(rawHref, resolvedHref, currentPageHref, hasDownloadAttr) {
    if (hasDownloadAttr) return null;

    const raw = typeof rawHref === 'string' ? rawHref.trim() : '';
    if (!raw || raw.startsWith('#')) return null;

    let parsed;
    try {
      parsed = new URL(resolvedHref || raw, currentPageHref || undefined);
    } catch {
      return null;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    if (currentPageHref) {
      try {
        const current = new URL(currentPageHref);
        if (
          parsed.origin === current.origin &&
          parsed.pathname === current.pathname &&
          parsed.search === current.search &&
          parsed.hash &&
          parsed.hash !== current.hash
        ) {
          return null;
        }
      } catch {
        // Ignore invalid currentPageHref
      }
    }

    return webUrl(unwrapRedirectUrl(parsed.href));
  }

  // Validate again after unwrapping redirects and at extension message boundaries.
  function webUrl(value) {
    if (typeof value !== 'string') return null;
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
      return url.href;
    } catch {
      return null;
    }
  }

  function secureOrigin(value) {
    const url = webUrl(value);
    return url?.startsWith('https://') ? new URL(url).origin : null;
  }

  // A grant is directional. A new embedding site, deployment, or port needs its own approval.
  function trustPair(source, destination) {
    const from = secureOrigin(source);
    const to = secureOrigin(destination);
    if (!from || !to) return null;
    const pair = { from, to };
    // Only the Arkham web app uses this companion API. Do not infer API
    // hosts from page content, redirects, or a shared parent domain.
    if (/^https:\/\/arkham-[a-z0-9-]*[a-z0-9]\.vercel\.arkm\.com$/.test(to)) {
      pair.api = 'https://api.arkm.com';
    }
    return pair;
  }

  function samePair(a, b) {
    return Boolean(a && b && a.from === b.from && a.to === b.to);
  }

  function formatDisplayAddress(urlString, pageTitle) {
    try {
      const parsed = new URL(urlString);
      const host = parsed.hostname.replace(/^www\./, '');
      const cleanTitle = typeof pageTitle === 'string' ? pageTitle.trim() : '';
      if (cleanTitle) {
        return { host, detail: cleanTitle };
      }
      const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
      return { host, detail: path };
    } catch {
      return { host: urlString || '', detail: '' };
    }
  }

  function formatTriggerLabel(settings, isMac) {
    const normalized = normalizeSettings(settings);
    const parts = [];
    if (normalized.modifiers.ctrl) parts.push(isMac ? '⌃ Ctrl' : 'Ctrl');
    if (normalized.modifiers.alt) parts.push(isMac ? '⌥ Option' : 'Alt');
    if (normalized.modifiers.shift) parts.push(isMac ? '⇧ Shift' : 'Shift');
    if (normalized.modifiers.meta) parts.push(isMac ? '⌘ Cmd' : 'Meta');

    const clickLabel = parts.length > 0 ? `${parts.join(' + ')} + Click` : '';
    if (clickLabel && normalized.middleClick) {
      return `${clickLabel} or Middle Click`;
    }
    if (clickLabel) return clickLabel;
    if (normalized.middleClick) return 'Middle Click';
    return 'Disabled';
  }

  const ShiftViewShared = {
    DEFAULT_SETTINGS,
    SIZE_PRESETS,
    STORAGE_KEYS,
    hasAnyModifier,
    normalizeSettings,
    matchesClickTrigger,
    unwrapRedirectUrl,
    getPreviewableUrl: getPeekableUrl,
    webUrl,
    secureOrigin,
    trustPair,
    samePair,
    formatDisplayAddress,
    formatTriggerLabel,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ShiftViewShared;
  } else {
    root.ShiftViewShared = ShiftViewShared;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
