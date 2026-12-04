importScripts('shared.js');

const {
  STORAGE_KEYS,
  normalizeSettings,
  getPreviewableUrl,
  buildCookieRuleGroups,
  isLikelySameSite,
} = self.ShiftViewShared;

const CONTEXT_MENU_ID = 'shiftview-open-link';
const SW_RULES_STORAGE_KEY = 'shiftViewSwRulesByTab';
const ACTIVE_PREVIEWS_STORAGE_KEY = 'shiftViewActiveByTab';
const PROMOTED_SCROLL_STORAGE_KEY = 'shiftViewPromotedScrollByTab';
const PREAUTH_TIMEOUT_MS = 4500;
const PROMOTED_SCROLL_TTL_MS = 15000;

const COOKIE_RESOURCE_TYPES = [
  'sub_frame',
  'xmlhttprequest',
  'script',
  'other',
  'image',
  'font',
  'stylesheet',
  'media',
  'websocket',
  'ping',
];

// Serialize session DNR rule updates so concurrent requests never collide on rule IDs.
let dnrQueue = Promise.resolve();
let memorySwRulesByTab = {};
let memoryActivePeeks = {};
let memoryPromotedScroll = {};

function enqueueDnr(fn) {
  const next = dnrQueue.then(fn, fn);
  dnrQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

async function getSessionMap(key, fallbackRef) {
  if (!chrome.storage?.session) return { ...fallbackRef() };
  try {
    const data = await chrome.storage.session.get(key);
    const map = data[key];
    return map && typeof map === 'object' ? { ...map } : {};
  } catch {
    return { ...fallbackRef() };
  }
}

async function saveSessionMap(key, map, setFallback) {
  setFallback({ ...map });
  if (!chrome.storage?.session) return;
  try {
    await chrome.storage.session.set({ [key]: map });
  } catch {
    // Fallback already updated
  }
}

const getSwRulesByTab = () => getSessionMap(SW_RULES_STORAGE_KEY, () => memorySwRulesByTab);
const saveSwRulesByTab = (m) =>
  saveSessionMap(SW_RULES_STORAGE_KEY, m, (v) => {
    memorySwRulesByTab = v;
  });

const getActivePeeks = () => getSessionMap(ACTIVE_PREVIEWS_STORAGE_KEY, () => memoryActivePeeks);
const saveActivePeeks = (m) =>
  saveSessionMap(ACTIVE_PREVIEWS_STORAGE_KEY, m, (v) => {
    memoryActivePeeks = v;
  });

const getPromotedScrollMap = () =>
  getSessionMap(PROMOTED_SCROLL_STORAGE_KEY, () => memoryPromotedScroll);
const savePromotedScrollMap = (m) =>
  saveSessionMap(PROMOTED_SCROLL_STORAGE_KEY, m, (v) => {
    memoryPromotedScroll = v;
  });

async function getSettings() {
  try {
    const data = await chrome.storage.sync.get(STORAGE_KEYS.SETTINGS);
    return normalizeSettings(data[STORAGE_KEYS.SETTINGS]);
  } catch {
    return normalizeSettings(null);
  }
}

async function updateBadge(settings) {
  try {
    if (settings.enabled) {
      await chrome.action.setBadgeText({ text: '' });
    } else {
      await chrome.action.setBadgeText({ text: 'OFF' });
      await chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
    }
  } catch {
    // Ignore badge errors
  }
}

function setupContextMenu() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create(
      {
        id: CONTEXT_MENU_ID,
        title: 'Open link in ShiftView',
        contexts: ['link'],
        documentUrlPatterns: ['http://*/*', 'https://*/*'],
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });
}

async function getCookieStoreIdForTab(tab) {
  if (!chrome.cookies?.getAllCookieStores) return undefined;
  try {
    const stores = await chrome.cookies.getAllCookieStores();
    const match = stores.find((s) => Array.isArray(s.tabIds) && s.tabIds.includes(tab.id));
    if (match) return match.id;
  } catch {
    // Fall back to default store
  }
  return undefined;
}

function makeFramingRule(id, tabId) {
  return {
    id,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      responseHeaders: [
        { header: 'x-frame-options', operation: 'remove' },
        { header: 'content-security-policy', operation: 'remove' },
        { header: 'content-security-policy-report-only', operation: 'remove' },
        { header: 'cross-origin-opener-policy', operation: 'remove' },
        { header: 'cross-origin-embedder-policy', operation: 'remove' },
      ],
    },
    condition: {
      tabIds: [tabId],
      resourceTypes: ['sub_frame'],
    },
  };
}

function makeCookieRule(id, targetTabId, group, excludedHost) {
  const condition = {
    tabIds: [targetTabId],
    requestDomains: [group.domain],
    resourceTypes: COOKIE_RESOURCE_TYPES,
  };

  if (
    excludedHost &&
    excludedHost !== group.domain &&
    !excludedHost.endsWith(`.${group.domain}`)
  ) {
    condition.excludedRequestDomains = [excludedHost];
  }

  return {
    id,
    priority: group.priority,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        {
          header: 'cookie',
          operation: 'set',
          value: group.cookieHeader,
        },
      ],
    },
    condition,
  };
}

async function getCookieGroupsForUrl(targetUrl, pageUrl, storeId, forceCrossSite = false) {
  if (!chrome.cookies?.getAll) return [];
  if (!forceCrossSite && pageUrl && isLikelySameSite(pageUrl, targetUrl)) return [];

  let targetHost;
  let pageHost = null;
  try {
    targetHost = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return [];
  }
  try {
    pageHost = pageUrl ? new URL(pageUrl).hostname.toLowerCase() : null;
  } catch {
    pageHost = null;
  }

  const query = storeId ? { url: targetUrl, storeId } : { url: targetUrl };
  let cookies = [];
  try {
    cookies = await chrome.cookies.getAll(query);
  } catch {
    return [];
  }

  const groups = buildCookieRuleGroups(targetHost, cookies);
  return groups.filter(
    (g) => !(pageHost && (pageHost === g.domain || pageHost.endsWith(`.${g.domain}`)))
  );
}

async function fetchWithTimeout(url, options, timeoutMs = PREAUTH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isLikelyVercelPreviewHost(hostname) {
  const h = (hostname || '').toLowerCase();
  return h.endsWith('.vercel.app') || h.includes('.vercel.');
}

async function hasVercelJwtCookie(targetUrl, storeId) {
  if (!chrome.cookies?.getAll) return false;
  try {
    const query = storeId ? { url: targetUrl, storeId } : { url: targetUrl };
    const cookies = await chrome.cookies.getAll(query);
    return cookies.some((c) => c && c.name === '_vercel_jwt');
  } catch {
    return false;
  }
}

/**
 * Installs framing + tab-scoped cookie rules + isolated Service Worker (-1) cookie rules.
 * SW rules are installed separately so they can never cause tab cookie rules to fail.
 */
async function installRulesForTab(tabId, pageHost, cookieGroupsByDomain, replaceExisting) {
  return enqueueDnr(async () => {
    const existing = await chrome.declarativeNetRequest.getSessionRules();
    const swMap = await getSwRulesByTab();
    const tabKey = String(tabId);
    const oldSwIds = Array.isArray(swMap[tabKey]) ? swMap[tabKey] : [];

    let nextId = existing.reduce((max, r) => (r.id > max ? r.id : max), 0) + 1;

    const removeRuleIds = replaceExisting
      ? Array.from(
          new Set([
            ...existing.filter((r) => r.condition?.tabIds?.includes(tabId)).map((r) => r.id),
            ...oldSwIds,
          ])
        )
      : [];

    const hasFramingRule =
      !replaceExisting &&
      existing.some(
        (r) =>
          r.condition?.tabIds?.includes(tabId) &&
          r.action?.responseHeaders?.some((h) => h.header === 'x-frame-options')
      );

    // When appending, replace any stale cookie rules for the same domains so refreshed cookies win.
    if (!replaceExisting && cookieGroupsByDomain.length > 0) {
      const updatingDomains = new Set(cookieGroupsByDomain.map((g) => g.domain));
      for (const r of existing) {
        const isTabRule = r.condition?.tabIds?.includes(tabId);
        const isOwnedSwRule = oldSwIds.includes(r.id);
        if (!isTabRule && !isOwnedSwRule) continue;
        const reqDomains = r.condition?.requestDomains || [];
        if (reqDomains.some((d) => updatingDomains.has(d))) {
          removeRuleIds.push(r.id);
        }
      }
    }

    const framingRules = hasFramingRule ? [] : [makeFramingRule(nextId++, tabId)];
    const tabCookieRules = cookieGroupsByDomain.map((g) =>
      makeCookieRule(nextId++, tabId, g, pageHost)
    );

    // 1) Install framing + tab-scoped cookie rules first.
    try {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds,
        addRules: [...framingRules, ...tabCookieRules],
      });
    } catch (err) {
      console.warn('[ShiftView] Tab cookie rule batch failed, retrying individually:', err);
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds,
        addRules: framingRules,
      });
      for (const rule of tabCookieRules) {
        try {
          await chrome.declarativeNetRequest.updateSessionRules({ addRules: [rule] });
        } catch (singleErr) {
          console.warn(
            '[ShiftView] Skipping rejected tab cookie rule for',
            rule.condition.requestDomains,
            singleErr
          );
        }
      }
    }

    // 2) Install Service Worker (TAB_ID_NONE = -1) cookie rules in isolation so SW script fetches
    //    (like Storybook MSW's /mockServiceWorker.js) and background SSO fetch also authenticate.
    const swTabId = typeof chrome.tabs?.TAB_ID_NONE === 'number' ? chrome.tabs.TAB_ID_NONE : -1;
    const swCookieRules = cookieGroupsByDomain.map((g) =>
      makeCookieRule(nextId++, swTabId, g, pageHost)
    );

    const survivingOldSwIds = replaceExisting
      ? []
      : oldSwIds.filter((id) => !removeRuleIds.includes(id));
    const addedSwIds = [];

    if (swCookieRules.length > 0) {
      try {
        await chrome.declarativeNetRequest.updateSessionRules({ addRules: swCookieRules });
        for (const r of swCookieRules) addedSwIds.push(r.id);
      } catch (swErr) {
        console.warn('[ShiftView] SW cookie rule install skipped:', swErr);
      }
    }

    swMap[tabKey] = [...survivingOldSwIds, ...addedSwIds];
    if (swMap[tabKey].length === 0) delete swMap[tabKey];
    await saveSwRulesByTab(swMap);
  });
}

function mergeCookieGroups(groupLists) {
  const byDomain = new Map();
  for (const list of groupLists) {
    for (const g of list) {
      const prev = byDomain.get(g.domain);
      if (!prev || g.priority >= prev.priority) {
        byDomain.set(g.domain, g);
      }
    }
  }
  return Array.from(byDomain.values());
}

/**
 * Runs Vercel Deployment Protection SSO inside the privileged service worker BEFORE
 * installing any cookie rule on the preview host (so we never overwrite the freshly
 * minted `_vercel_jwt` cookie mid-redirect and cause an infinite redirect loop).
 */
async function preAuthVercelPreview(targetUrl, storeId) {
  try {
    const res = await fetchWithTimeout(targetUrl, {
      method: 'GET',
      credentials: 'include',
      redirect: 'follow',
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    res.body?.cancel?.().catch(() => {});
  } catch (err) {
    console.warn('[ShiftView] Vercel SSO pre-auth fetch ended early:', err);
  }
  return await hasVercelJwtCookie(targetUrl, storeId);
}

async function trackActivePeek(tabId, targetUrl, pageUrl, storeId) {
  const peeks = await getActivePeeks();
  const key = String(tabId);
  const existing = peeks[key];
  let host = '';
  try {
    host = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return;
  }

  const hosts = Array.isArray(existing?.hosts) ? Array.from(new Set([...existing.hosts, host])) : [host];
  peeks[key] = {
    targetUrl,
    pageUrl: pageUrl || existing?.pageUrl || '',
    storeId: storeId || existing?.storeId || undefined,
    hosts,
  };
  await saveActivePeeks(peeks);
}

async function preparePeekRules(tab, rawUrl, pageUrl, replaceExisting = true) {
  const url = getPreviewableUrl(rawUrl, rawUrl, null, false);
  if (!url || !tab || typeof tab.id !== 'number') {
    return { ok: false, reason: 'invalid-target' };
  }

  const settings = await getSettings();
  const tabId = tab.id;

  let targetHost = '';
  let pageHost = null;
  try {
    targetHost = new URL(url).hostname.toLowerCase();
  } catch {
    return { ok: false, reason: 'invalid-target' };
  }
  try {
    pageHost = pageUrl ? new URL(pageUrl).hostname.toLowerCase() : null;
  } catch {
    pageHost = null;
  }

  const isVercelPreview = isLikelyVercelPreviewHost(targetHost);
  const isCrossSite = !pageUrl || !isLikelySameSite(pageUrl, url);

  if (!settings.preserveCookies || (!isCrossSite && !isVercelPreview)) {
    await installRulesForTab(tabId, pageHost, [], replaceExisting);
    return { ok: true, url };
  }

  const storeId = await getCookieStoreIdForTab(tab);

  const needsVercelSso =
    replaceExisting && isVercelPreview && !(await hasVercelJwtCookie(url, storeId));

  if (needsVercelSso) {
    // CRITICAL: Install ONLY framing + vercel.com cookies BEFORE running SSO pre-auth.
    // Do NOT set a stale Cookie rule on targetHost yet, otherwise it would overwrite the
    // newly minted `_vercel_jwt` on the post-nonce redirect and cause a redirect loop!
    const vercelGroups = await getCookieGroupsForUrl('https://vercel.com/', pageUrl, storeId, true);
    await installRulesForTab(tabId, pageHost, vercelGroups, true);

    await preAuthVercelPreview(url, storeId);

    // Now targetHost's freshly minted `_vercel_jwt` is in Chrome's cookie store.
    const targetGroups = await getCookieGroupsForUrl(url, pageUrl, storeId, false);
    if (targetGroups.length > 0) {
      await installRulesForTab(tabId, pageHost, targetGroups, false);
    }
    await trackActivePeek(tabId, url, pageUrl, storeId);
    return { ok: true, url };
  }

  await trackActivePeek(tabId, url, pageUrl, storeId);

  // Standard path: install framing + target cookies (plus vercel.com if it's a Vercel preview).
  const groupLists = [];
  if (isCrossSite) {
    groupLists.push(await getCookieGroupsForUrl(url, pageUrl, storeId, false));
  }
  if (isVercelPreview) {
    groupLists.push(await getCookieGroupsForUrl('https://vercel.com/', pageUrl, storeId, true));
  }

  const merged = mergeCookieGroups(groupLists);
  await installRulesForTab(tabId, pageHost, merged, replaceExisting);
  return { ok: true, url };
}

async function clearPeekRules(tabId) {
  if (typeof tabId !== 'number') return { ok: false };

  const peeks = await getActivePeeks();
  if (peeks[String(tabId)]) {
    delete peeks[String(tabId)];
    await saveActivePeeks(peeks);
  }

  return enqueueDnr(async () => {
    const existing = await chrome.declarativeNetRequest.getSessionRules();
    const swMap = await getSwRulesByTab();
    const tabKey = String(tabId);
    const swIds = Array.isArray(swMap[tabKey]) ? swMap[tabKey] : [];

    const removeRuleIds = Array.from(
      new Set([
        ...existing.filter((r) => r.condition?.tabIds?.includes(tabId)).map((r) => r.id),
        ...swIds,
      ])
    );

    if (removeRuleIds.length > 0) {
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds });
    }

    if (swMap[tabKey]) {
      delete swMap[tabKey];
      await saveSwRulesByTab(swMap);
    }

    return { ok: true };
  });
}

async function openInFullTab(url, senderTab, scroll) {
  const validUrl = getPreviewableUrl(url, url, null, false);
  if (!validUrl) return { ok: false };

  const createOpts = { url: validUrl, active: true };
  if (senderTab && typeof senderTab.windowId === 'number') {
    createOpts.windowId = senderTab.windowId;
  }
  if (senderTab && typeof senderTab.index === 'number') {
    createOpts.index = senderTab.index + 1;
  }

  const createdTab = await chrome.tabs.create(createOpts);
  if (
    createdTab &&
    typeof createdTab.id === 'number' &&
    scroll &&
    (Number(scroll.x) > 0 || Number(scroll.y) > 0)
  ) {
    const map = await getPromotedScrollMap();
    map[String(createdTab.id)] = {
      x: Math.round(Number(scroll.x) || 0),
      y: Math.round(Number(scroll.y) || 0),
      expiresAt: Date.now() + PROMOTED_SCROLL_TTL_MS,
    };
    await savePromotedScrollMap(map);
  }

  if (senderTab && typeof senderTab.id === 'number') {
    await clearPeekRules(senderTab.id);
  }
  return { ok: true };
}

async function consumePromotedScroll(tabId) {
  if (typeof tabId !== 'number') return { scroll: null };
  const map = await getPromotedScrollMap();
  const key = String(tabId);
  const entry = map[key];
  if (!entry) return { scroll: null };

  delete map[key];
  await savePromotedScrollMap(map);

  if (Date.now() > (entry.expiresAt || 0)) {
    return { scroll: null };
  }
  return { scroll: { x: entry.x, y: entry.y } };
}

// --- Live Cookie Sync for Open Peek Modals ---
// If a site mints or rotates a cookie (e.g. `_vercel_jwt`) while Peek is open, refresh that
// tab's DNR cookie rule immediately so subsequent requests never send stale cookies.
if (chrome.cookies?.onChanged) {
  chrome.cookies.onChanged.addListener(async (changeInfo) => {
    if (!changeInfo?.cookie?.domain) return;
    const peeks = await getActivePeeks();
    const entries = Object.entries(peeks);
    if (entries.length === 0) return;

    const cookieDomain = changeInfo.cookie.domain.replace(/^\./, '').toLowerCase();

    for (const [tabIdStr, peek] of entries) {
      const matchesPeekHost = (peek.hosts || []).some(
        (h) => h === cookieDomain || h.endsWith(`.${cookieDomain}`)
      );
      if (!matchesPeekHost) continue;

      let pageHost = null;
      try {
        pageHost = peek.pageUrl ? new URL(peek.pageUrl).hostname.toLowerCase() : null;
      } catch {
        pageHost = null;
      }

      const refreshed = await getCookieGroupsForUrl(
        peek.targetUrl,
        peek.pageUrl,
        peek.storeId,
        false
      );
      if (refreshed.length > 0) {
        await installRulesForTab(Number(tabIdStr), pageHost, refreshed, false);
      }
    }
  });
}

// --- Event Listeners ---

chrome.runtime.onInstalled.addListener(async () => {
  setupContextMenu();
  const settings = await getSettings();
  await updateBadge(settings);
});

chrome.runtime.onStartup.addListener(async () => {
  setupContextMenu();
  const settings = await getSettings();
  await updateBadge(settings);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'sync' && changes[STORAGE_KEYS.SETTINGS]) {
    const updated = normalizeSettings(changes[STORAGE_KEYS.SETTINGS].newValue);
    updateBadge(updated);
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !info.linkUrl || !tab || typeof tab.id !== 'number') {
    return;
  }
  chrome.tabs
    .sendMessage(tab.id, { action: 'OPEN_PEEK_MODAL', url: info.linkUrl }, { frameId: 0 })
    .catch(() => {
      openInFullTab(info.linkUrl, tab).catch(() => {});
    });
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  let targetTabId = tab?.id;
  if (typeof targetTabId !== 'number') {
    try {
      const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      targetTabId = active?.id;
    } catch {
      return;
    }
  }
  if (typeof targetTabId !== 'number') return;

  chrome.tabs
    .sendMessage(targetTabId, { action: 'PEEK_COMMAND', command }, { frameId: 0 })
    .catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearPeekRules(tabId).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading' && changeInfo.url) {
    clearPeekRules(tabId).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  switch (message.action) {
    case 'PREPARE_PEEK_IFRAME': {
      preparePeekRules(sender.tab, message.url, message.pageUrl, true)
        .then(sendResponse)
        .catch((err) => {
          console.error('[ShiftView] PREPARE_PEEK_IFRAME failed:', err);
          sendResponse({ ok: false, error: String(err) });
        });
      return true;
    }

    case 'PEEK_FRAME_NAVIGATED': {
      preparePeekRules(sender.tab, message.url, message.pageUrl, false)
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    case 'CLOSE_PEEK_IFRAME': {
      clearPeekRules(sender.tab?.id)
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    case 'OPEN_IN_FULL_TAB': {
      openInFullTab(message.url, sender.tab, message.scroll)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    case 'CONSUME_PROMOTED_SCROLL': {
      consumePromotedScroll(sender.tab?.id)
        .then(sendResponse)
        .catch(() => sendResponse({ scroll: null }));
      return true;
    }

    case 'RELAY_OPEN_PEEK': {
      if (sender.tab && typeof sender.tab.id === 'number' && message.url) {
        chrome.tabs
          .sendMessage(sender.tab.id, { action: 'OPEN_PEEK_MODAL', url: message.url }, { frameId: 0 })
          .then(() => sendResponse({ ok: true }))
          .catch(() => sendResponse({ ok: false }));
        return true;
      }
      sendResponse({ ok: false });
      return false;
    }

    default:
      return false;
  }
});
