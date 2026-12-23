importScripts('shared.js', 'rules.js');

const { SIZE_PRESETS, STORAGE_KEYS, normalizeSettings, webUrl, getPreviewableUrl, trustPair, samePair } = self.ShiftViewShared;
const { framingRule, cookieRules, arkhamReadRules } = self.ShiftViewRules;
const CONTEXT_MENU_ID = 'shiftview-open-link';
const PREAUTH_TIMEOUT_MS = 6000;
const PROMOTED_SCROLL_TTL_MS = 15000;
const SESSION_PREFIX = 'preview:';
const FRAME_PREFIX = '__shiftview_modal_frame__:';
const hostUrl = chrome.runtime.getURL('preview.html');
const popupUrl = chrome.runtime.getURL('popup.html');
const activePreAuthByTab = new Map();
const previews = new Map();
const session = chrome.storage.session;
const dnr = chrome.declarativeNetRequest;

// One ordered writer for preview state and rule IDs. A delayed operation
// (notably Vercel SSO) must recheck its original token before committing.
let queue = restore();
function serialize(fn) {
  const result = queue.then(fn, fn);
  queue = result.catch(() => {});
  return result;
}

async function restore() {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  const items = await session.get(null);
  for (const [key, preview] of Object.entries(items)) {
    if (key.startsWith(SESSION_PREFIX)) previews.set(preview.tabId, preview);
  }
  const settings = await getSettings();
  const pairs = await getPairs();
  for (const p of previews.values()) {
    const owner = await frameInfo(p.tabId, 0);
    let live = settings.enabled && owner?.documentId === p.owner && owner.documentLifecycle === 'active';
    if (p.trusted) {
      live = live && settings.preserveCookies && (!p.saved || hasGrant(pairs, p.pair));
      if (p.native) {
        const windowTab = await chrome.tabs.get(p.native.tabId).catch(() => null);
        live = live && windowTab?.windowId === p.native.windowId;
      } else {
        const child = p.frameId && await frameInfo(p.tabId, p.frameId);
        live = live && p.hostDoc && p.frameDoc && child?.documentId === p.frameDoc &&
          child.parentDocumentId === p.hostDoc;
      }
    }
    if (!live) await close(p.tabId, true);
  }
  const orphans = (await dnr.getSessionRules()).filter(rule => {
    const ids = rule.condition.tabIds;
    return ids?.length !== 1 || !previews.get(ids[0])?.hostDoc;
  });
  if (orphans.length) await dnr.updateSessionRules({ removeRuleIds: orphans.map(r => r.id) });
}

async function save(p) {
  await session.set({ [SESSION_PREFIX + p.tabId]: p });
  previews.set(p.tabId, p);
}

async function frameInfo(tabId, frameId) {
  return chrome.webNavigation.getFrame({ tabId, frameId }).catch(() => null);
}

function tell(tabId, documentId, message) {
  return chrome.tabs.sendMessage(tabId, message, { documentId }).catch(() => null);
}

async function replaceRules(tabId, rules) {
  const existing = await dnr.getSessionRules();
  const removeRuleIds = existing.filter(r => r.condition.tabIds?.includes(tabId)).map(r => r.id);
  if (!removeRuleIds.length && !rules.length) return;
  const used = new Set(existing.map(r => r.id));
  let id = 1;
  const addRules = rules.map(rule => {
    while (used.has(id)) id++;
    return { ...rule, id: id++ };
  });
  try {
    await dnr.updateSessionRules({ removeRuleIds, addRules });
  } catch (error) {
    // A rejected update is atomic. Don't leave the previous cookie value active.
    if (removeRuleIds.length) await dnr.updateSessionRules({ removeRuleIds });
    throw error;
  }
}

async function close(tabId, notify = false) {
  const p = previews.get(tabId);
  if (!p) return;
  cancelPreAuthForTab(tabId);
  if (p.trusted) await replaceRules(tabId, []);
  if (p.native) {
    const tab = await chrome.tabs.get(p.native.tabId).catch(() => null);
    // A tab detached into another window is now under the user's control.
    if (tab?.windowId === p.native.windowId) await chrome.tabs.remove(tab.id).catch(() => {});
  }
  previews.delete(tabId);
  await session.remove(SESSION_PREFIX + tabId);
  if (notify) void tell(tabId, p.owner, { action: 'CLOSED', token: p.token });
}

async function getPairs() {
  return (await chrome.storage.local.get(STORAGE_KEYS.TRUSTED))[STORAGE_KEYS.TRUSTED] || [];
}

function hasGrant(pairs, pair) {
  // Older approvals covered only the deployment. Keep those removable but
  // require fresh consent before using a separate API.
  return pairs.some(entry => samePair(entry, pair) && entry.api === pair.api);
}

async function changeTrust(pair, remove) {
  const canonical = trustPair(pair?.from, pair?.to);
  if (!canonical || !samePair(pair, canonical) || (!remove && canonical.api !== pair.api)) return { ok: false };
  const pairs = (await getPairs()).filter(entry => !samePair(entry, pair));
  if (!remove) pairs.push(canonical);
  await chrome.storage.local.set({ [STORAGE_KEYS.TRUSTED]: pairs });
  if (remove) {
    for (const p of previews.values()) {
      if (p.trusted && samePair(pair, p.pair)) await close(p.tabId, true);
    }
  }
  return { ok: true };
}

async function getSettings() {
  try {
    const data = await chrome.storage.sync.get(STORAGE_KEYS.SETTINGS);
    return normalizeSettings(data[STORAGE_KEYS.SETTINGS]);
  } catch {
    return normalizeSettings({ enabled: false });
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
    // Withhold cookie rules when the store is unknown
  }
  return undefined;
}

function isVercelLoginUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    return (
      (parsed.origin === 'https://vercel.com' || parsed.origin === 'https://www.vercel.com') &&
      /^\/(login|signup|signin)(\/|$)/i.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

// Keep the deployment as the copy/promote destination when its ordinary
// preview lands on Vercel's login page. Never use a redirect parameter as
// the approval target, or infer trust from a hostname containing "vercel".
function recordFrameUrl(p, url) {
  p.vercelLogin = !p.trusted && !!p.pair && isVercelLoginUrl(url) &&
    p.pair.to !== 'https://vercel.com' && p.pair.to !== 'https://www.vercel.com';
  p.url = p.vercelLogin ? p.entryUrl : url;
}

async function hasVercelJwtCookie(targetUrl, storeId) {
  if (!chrome.cookies?.getAll) return false;
  try {
    if (!storeId) return false;
    const query = { url: targetUrl, storeId };
    const cookies = await chrome.cookies.getAll(query);
    return cookies.some((c) => c && c.name === '_vercel_jwt');
  } catch {
    return false;
  }
}

function cancelPreAuthForTab(openerTabId) {
  const cancel = activePreAuthByTab.get(openerTabId);
  if (cancel) {
    activePreAuthByTab.delete(openerTabId);
    cancel();
  }
}

/**
 * Completes Vercel Deployment Protection SSO for a fresh preview host using a brief,
 * unfocused native top-level tab (`active: false`).
 *
 * Why a native tab instead of service-worker `fetch()`?
 * Vercel's Deployment Protection flow (`preview -> 401/307 -> vercel.com/sso-api ->
 * preview?_vercel_sso_nonce=... -> Set-Cookie: _vercel_jwt; SameSite=Lax`) relies on
 * top-level navigation (`Sec-Fetch-Mode: navigate`, JS/HTML redirects, and SameSite=Lax
 * nonce cookies across the cross-site redirect back to the preview host).
 *
 * The instant `_vercel_jwt` lands in Chrome's cookie store (or the page finishes loading
 * unprotected, or hits vercel.com/login), the temporary tab is immediately removed.
 */
async function preAuthVercelPreviewInBackgroundTab(openerTab, targetUrl, targetHost, storeId, token) {
  cancelPreAuthForTab(openerTab.id);

  let authTab;
  try {
    const createOpts = { url: targetUrl, active: false };
    if (typeof openerTab.windowId === 'number') {
      createOpts.windowId = openerTab.windowId;
    }
    authTab = await chrome.tabs.create(createOpts);
  } catch (err) {
    // Continue with normal navigation if the browser can't open the sign-in tab.
    return false;
  }

  if (!authTab || typeof authTab.id !== 'number') return false;
  const authTabId = authTab.id;

  if (previews.get(openerTab.id)?.token !== token) {
    await chrome.tabs.remove(authTabId).catch(() => {});
    return false;
  }
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    function finish(minted) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activePreAuthByTab.get(openerTab.id) === cancelFn) {
        activePreAuthByTab.delete(openerTab.id);
      }
      if (chrome.cookies?.onChanged) {
        chrome.cookies.onChanged.removeListener(onCookieChanged);
      }
      chrome.tabs.onUpdated.removeListener(onTabUpdated);
      chrome.tabs.onRemoved.removeListener(onTabRemoved);
      chrome.tabs.remove(authTabId).catch(() => {});
      resolve(Boolean(minted));
    }

    function cancelFn() {
      finish(false);
    }

    function onCookieChanged(changeInfo) {
      if (changeInfo.removed) return;
      const cookie = changeInfo.cookie;
      if (!cookie || cookie.name !== '_vercel_jwt') return;
      if (storeId && cookie.storeId && cookie.storeId !== storeId) return;
      const cookieDomain = String(cookie.domain || '').replace(/^\./, '').toLowerCase();
      if (targetHost === cookieDomain || targetHost.endsWith(`.${cookieDomain}`)) {
        finish(true);
      }
    }

    async function onTabUpdated(updatedTabId, changeInfo, tabObj) {
      if (updatedTabId !== authTabId) return;
      const currentUrl = changeInfo.url || tabObj?.url || '';

      if (currentUrl && isVercelLoginUrl(currentUrl)) {
        // User is actually signed out of Vercel; stop immediately.
        finish(false);
        return;
      }

      if (changeInfo.status === 'complete') {
        const hasJwt = await hasVercelJwtCookie(targetUrl, storeId);
        if (hasJwt) {
          finish(true);
          return;
        }
        // If it finished loading on the target host itself (not an SSO redirect), it's unprotected.
        try {
          if (currentUrl && new URL(currentUrl).hostname.toLowerCase() === targetHost) {
            finish(false);
          }
        } catch {
          // Wait for timeout or cookie
        }
      }
    }

    function onTabRemoved(removedTabId) {
      if (removedTabId === authTabId) {
        finish(false);
      }
    }

    activePreAuthByTab.set(openerTab.id, cancelFn);
    if (chrome.cookies?.onChanged) {
      chrome.cookies.onChanged.addListener(onCookieChanged);
    }
    chrome.tabs.onUpdated.addListener(onTabUpdated);
    chrome.tabs.onRemoved.addListener(onTabRemoved);
    timer = setTimeout(async () => {
      const hasJwt = await hasVercelJwtCookie(targetUrl, storeId);
      finish(hasJwt);
    }, PREAUTH_TIMEOUT_MS);

    // Check once immediately in case `_vercel_jwt` landed before listeners attached.
    hasVercelJwtCookie(targetUrl, storeId).then((hasJwt) => {
      if (hasJwt) finish(true);
    });
  });
}


// The extension page initiates the approved document load. Chrome applies its
// own navigation cookies. Only same-site subresources need compatibility rules.
async function refreshRules(p) {
  const { tabId, pair, storeId, url } = p;
  if (!p.hostDoc || p.native || new URL(url).origin !== pair.to) {
    await replaceRules(tabId, []);
    return;
  }
  const frame = framingRule(tabId, pair.to, chrome.runtime.id);
  let cookies = [];
  // Chrome matches an initiator domain's subdomains too. Do not install
  // a cookie rule that would also match the page hosting the preview.
  const source = new URL(pair.from).hostname;
  const destination = new URL(pair.to).hostname;
  const useCookies = storeId && source !== destination && !source.endsWith('.' + destination);
  if (useCookies) {
    cookies = await chrome.cookies.getAll({ url, storeId }).catch(() => []);
  }
  const rules = cookieRules(tabId, url, storeId, cookies);
  if (useCookies && pair.api && pair.api === trustPair(pair.from, pair.to)?.api) {
    const sessions = await chrome.cookies.getAll({
      url: pair.api + '/', storeId, name: 'arkham_session',
    }).catch(() => []);
    rules.push(...arkhamReadRules(tabId, pair, storeId, sessions));
  }
  try {
    await replaceRules(tabId, [frame, ...rules]);
  } catch {
    await replaceRules(tabId, [frame]);
  }
}

const denied = { ok: false };

async function prepare(message, sender) {
  const tab = sender.tab;
  const tabId = tab.id;
  const p = await serialize(async () => {
    const url = webUrl(message.url);
    if (!url || sender.frameId !== 0 || !/^[0-9a-f]{24}$/.test(message.token)) return null;
    const owner = await frameInfo(tabId, 0);
    const settings = await getSettings();
    if (!settings.enabled || !owner || owner.documentId !== sender.documentId ||
        owner.documentLifecycle !== 'active') return null;
    const pair = settings.preserveCookies ? trustPair(owner.url, url) : null;
    const previous = previews.get(tabId);
    const consent = message.consent;
    if (consent && (!pair || !['once', 'always'].includes(consent) ||
        previous?.token !== message.previous || previous.owner !== owner.documentId ||
        previous.entryUrl !== url || previous.trusted || !samePair(pair, previous.pair) ||
        message.api !== pair.api || previous.pair.api !== pair.api)) return null;

    await close(tabId);
    if (consent === 'always') await changeTrust(pair, false);
    const saved = !!pair && hasGrant(await getPairs(), pair);
    const trusted = !!consent || saved;
    const next = {
      tabId, token: message.token, owner: owner.documentId, entryUrl: url, url, pair, saved, trusted,
      vercelRedirect: !!consent && previous.vercelLogin === true,
      frameKey: crypto.randomUUID(),
      storeId: trusted ? await getCookieStoreIdForTab(tab) : undefined,
    };
    await save(next);
    return next;
  });
  if (!p) return denied;
  const target = new URL(p.url);
  if (p.trusted && p.storeId && !target.port && (target.hostname.endsWith('.vercel.app') || p.vercelRedirect) &&
      !(await hasVercelJwtCookie(p.url, p.storeId)) && previews.get(tabId) === p) {
    await preAuthVercelPreviewInBackgroundTab(tab, p.url, target.hostname, p.storeId, p.token);
  }
  return serialize(async () => {
    if (previews.get(tabId) !== p) return denied;
    return {
      ok: true, trusted: p.trusted, canTrust: !!p.pair, api: p.pair?.api,
      name: p.trusted ? '' : FRAME_PREFIX + p.frameKey,
      src: p.trusted ? hostUrl + '#' + p.frameKey : p.url,
    };
  });
}

async function hostReady(p, sender, token) {
  if (!p?.trusted || p.hostDoc || p.native || !token || token !== p.frameKey ||
      sender.url !== hostUrl + '#' + token || sender.origin !== 'chrome-extension://' + chrome.runtime.id) return denied;
  // webNavigation omits chrome-extension:// documents. preview.js also
  // requires a direct child of the top frame, and this key is single use.
  const owner = await frameInfo(p.tabId, 0);
  if (sender.frameId <= 0 || owner?.documentId !== p.owner || owner.documentLifecycle !== 'active') return denied;
  p.hostDoc = sender.documentId;
  p.hostFrame = sender.frameId;
  p.frameKey = crypto.randomUUID();
  await save(p);
  await refreshRules(p);
  return { ok: true, url: p.url, name: FRAME_PREFIX + p.frameKey };
}

async function registerFrame(p, sender, key) {
  if (!p || p.native || sender.frameId === 0 || !webUrl(sender.url)) return denied;
  if (p.frameId != null ? p.frameId !== sender.frameId : key !== p.frameKey) return denied;
  const info = await frameInfo(p.tabId, sender.frameId);
  const parent = p.trusted ? p.hostDoc : p.owner;
  if (!parent || info?.parentDocumentId !== parent || info.documentId !== sender.documentId) return denied;
  if (p.trusted && new URL(sender.url).origin !== p.pair.to) {
    await close(p.tabId, true);
    return denied;
  }
  const changed = p.url !== sender.url;
  p.frameId = sender.frameId;
  p.frameDoc = sender.documentId;
  recordFrameUrl(p, sender.url);
  await save(p);
  if (changed && p.trusted) await refreshRules(p);
  return { ok: true, trusted: p.trusted };
}

async function navigateTrusted(p, url) {
  if (!p.trusted || !p.hostDoc || !p.frameDoc || !webUrl(url) ||
      new URL(url).origin !== p.pair.to) return denied;
  const previous = { ...p };
  // Setting src to the current URL with a fragment is only a hash
  // navigation. The wrapper must create a new browsing context to reload it.
  const recreate = url === p.url && url.includes('#');
  if (recreate) p.frameId = null;
  p.frameDoc = null;
  p.url = url;
  await save(p);
  await refreshRules(p);
  void tell(p.tabId, p.owner, { action: 'NAVIGATING', token: p.token, url });
  const result = await chrome.runtime.sendMessage({
    action: 'HOST_NAVIGATE', recipient: FRAME_PREFIX + p.frameKey, url, recreate,
  }).catch(() => null);
  if (!result?.ok) {
    await save(previous);
    await refreshRules(previous);
    void tell(p.tabId, p.owner, { action: 'FRAME_EVENT', type: 'info', token: p.token, url: previous.url });
    return denied;
  }
  return result;
}

async function relay(p, sender, message) {
  if (!p || sender.documentId !== p.frameDoc || sender.frameId !== p.frameId) return denied;
  if (message.type === 'navigate') return navigateTrusted(p, message.url);
  const payload = { action: 'FRAME_EVENT', token: p.token, type: message.type };
  if (message.type === 'info') {
    const url = webUrl(message.url);
    if (!url || new URL(url).origin !== sender.origin) return denied;
    if (p.url !== url && !p.vercelLogin) {
      recordFrameUrl(p, url);
      await save(p);
      if (p.trusted) await refreshRules(p);
    }
    payload.vercelLogin = p.vercelLogin;
    payload.url = p.url;
    payload.title = p.vercelLogin ? '' : String(message.title || '').slice(0, 512);
  } else if (message.type === 'blocked-canvas') {
    if (!p.trusted || !p.hostDoc || p.native || !sender.tab.active) return denied;
    const frames = await chrome.webNavigation.getAllFrames({ tabId: p.tabId });
    const current = frames?.find(f => f.frameId === p.frameId);
    const url = webUrl(current?.url);
    if (!url || new URL(url).origin !== p.pair.to || current.documentId !== p.frameDoc ||
        current.parentDocumentId !== p.hostDoc || current.documentLifecycle !== 'active') return denied;
    if (!frames.some(f => f.errorOccurred &&
        f.parentDocumentId === p.frameDoc && f.parentFrameId === p.frameId)) return denied;
    // Preserve SPA navigation. Only the browser supplies the fallback URL.
    p.url = url;
    payload.type = 'window-fallback';
    payload.opened = (await openWindow(p, sender.tab).catch(() => denied)).ok;
  } else if (message.type === 'scroll') {
    payload.x = Number(message.x) || 0;
    payload.y = Number(message.y) || 0;
  } else if (!['close', 'promote', 'copy-url', 'copied-url'].includes(message.type)) return denied;
  void tell(p.tabId, p.owner, payload);
  return { ok: true };
}

async function openInFullTab(url, senderTab, scroll) {
  const validUrl = webUrl(url);
  if (!validUrl) return denied;
  const created = await chrome.tabs.create({
    url: validUrl, active: true, windowId: senderTab.windowId, index: senderTab.index + 1,
  });
  if (created?.id != null && (scroll?.y > 0 || scroll?.x > 0)) {
    await session.set({ ['scroll:' + created.id]: {
      x: Math.round(Number(scroll.x) || 0), y: Math.round(Number(scroll.y) || 0),
      origin: new URL(validUrl).origin, expiresAt: Date.now() + PROMOTED_SCROLL_TTL_MS,
    } });
  }
  return { ok: true };
}

// A site may prohibit embedding via CSP. In that case Chrome handles all
// authentication in a normal top-level browsing context, with no network rules.
async function openWindow(p, tab) {
  if (!p.trusted || !p.hostDoc || p.native || new URL(p.url).origin !== p.pair.to) return denied;
  await replaceRules(p.tabId, []);
  p.hostDoc = null;
  p.frameId = null;
  p.frameDoc = null;
  p.frameKey = null;
  await save(p);
  const settings = await getSettings();
  const parent = await chrome.windows.get(tab.windowId);
  const owner = await frameInfo(p.tabId, 0);
  if (!settings.enabled || !settings.preserveCookies || owner?.documentId !== p.owner ||
      !tab.active || !parent.focused) return denied;
  const preset = SIZE_PRESETS[settings.sizePreset];
  const width = Math.min(Math.round(tab.width * preset.widthVw / 100), preset.maxWidthPx);
  const height = Math.min(Math.round(tab.height * preset.heightVh / 100), preset.maxHeightPx);
  const options = { type: 'popup', focused: true, url: p.url, incognito: tab.incognito };
  let win;
  try {
    win = await chrome.windows.create({
      ...options, width, height,
      left: parent.left + Math.round((parent.width - width) / 2),
      top: parent.top + parent.height - tab.height + Math.round((tab.height - height) / 2),
    });
  } catch (error) {
    // Chrome can reject calculated bounds on a scaled or partially off-screen window.
    if (!/bounds/i.test(error.message)) throw error;
    win = await chrome.windows.create(options);
  }
  const nativeTab = win.tabs?.[0] || (await chrome.tabs.query({ windowId: win.id }))[0];
  if (!nativeTab) return denied;
  p.native = { windowId: win.id, tabId: nativeTab.id };
  await save(p);
  return { ok: true };
}

function windowPreview(tab) {
  return [...previews.values()].find(p => p.native?.tabId === tab.id && p.native.windowId === tab.windowId);
}

async function windowCommand(sender, message) {
  const p = windowPreview(sender.tab);
  if (!p || sender.frameId !== 0) return denied;
  if (message.cmd === 'promote') {
    const original = await chrome.tabs.get(p.tabId);
    const result = await openInFullTab(sender.tab.url, original, message.scroll);
    if (!result.ok) return result;
  } else if (message.cmd !== 'close') return denied;
  await close(p.tabId, true);
  return { ok: true };
}

async function consumeScroll(sender) {
  if (sender.frameId !== 0) return denied;
  if (windowPreview(sender.tab)) return { native: true };
  const key = 'scroll:' + sender.tab.id;
  const entry = (await session.get(key))[key];
  if (!entry) return { scroll: null };
  await session.remove(key);
  if (Date.now() > entry.expiresAt || sender.origin !== entry.origin) return { scroll: null };
  return { scroll: { x: entry.x, y: entry.y } };
}

async function handle(message, sender) {
  if (sender.id !== chrome.runtime.id || !message?.action) return denied;
  if (message.action === 'CHANGE_TRUST') {
    if (sender.url !== popupUrl) return denied;
    return serialize(() => changeTrust(message.pair, message.remove === true));
  }
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId) || tabId < 0 || !sender.documentId) return denied;
  if (message.action === 'PREPARE_PEEK_IFRAME') return prepare(message, sender);
  return serialize(async () => {
    const p = previews.get(tabId);
    switch (message.action) {
      case 'WINDOW_CMD': return windowCommand(sender, message);
      case 'HOST_LOADED':
        if (p?.hostDoc !== sender.documentId || p.hostFrame !== sender.frameId) return denied;
        void tell(p.tabId, p.owner, { action: 'HOST_LOADED', token: p.token });
        return { ok: true };
      case 'HOST_READY': return hostReady(p, sender, message.token);
      case 'FRAME_READY': return registerFrame(p, sender, message.key);
      case 'FRAME_EVENT': return relay(p, sender, message);
      case 'CONSUME_PROMOTED_SCROLL': return consumeScroll(sender);
      case 'RELAY_OPEN_PEEK': {
        const url = webUrl(message.url);
        if (!url || sender.frameId === 0 || !(await getSettings()).enabled) return denied;
        void chrome.tabs.sendMessage(tabId, { action: 'OPEN_PEEK_MODAL', url }, { frameId: 0 }).catch(() => {});
        return { ok: true };
      }
    }
    if (!p || sender.frameId !== 0 || p.owner !== sender.documentId || message.token !== p.token) return denied;
    switch (message.action) {
      case 'FRAME_CMD':
        if (!p.frameDoc || !['back', 'forward', 'reload'].includes(message.cmd)) return denied;
        if (p.trusted && message.cmd === 'reload') return navigateTrusted(p, p.url);
        void tell(tabId, p.frameDoc, { action: 'FRAME_CMD', cmd: message.cmd });
        return { ok: true };
      case 'BLOCKED': return p.frameDoc ? denied : openWindow(p, sender.tab);
      case 'TIMEOUT':
        if (!p.trusted || p.frameDoc || p.native) return denied;
        await replaceRules(tabId, []);
        p.hostDoc = null;
        p.frameKey = null;
        await save(p);
        return { ok: true };
      case 'CLOSE_PEEK_IFRAME':
        await close(tabId);
        return { ok: true };
      case 'OPEN_IN_FULL_TAB':
        await close(tabId);
        return openInFullTab(p.url, sender.tab, message.scroll);
      default: return denied;
    }
  });
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  handle(message, sender).then(respond, () => respond(denied));
  return true;
});

chrome.cookies.onChanged.addListener(({ cookie }) => {
  if (!cookie || cookie.partitionKey) return;
  const domain = cookie.domain.replace(/^\./, '').toLowerCase();
  serialize(async () => {
    for (const p of previews.values()) {
      if (!p.trusted || !p.hostDoc || p.storeId !== cookie.storeId) continue;
      const host = new URL(p.url).hostname;
      const matches = name => name === domain || (!cookie.hostOnly && name.endsWith('.' + domain));
      if (matches(host) || (p.pair.api && cookie.name === 'arkham_session' &&
          matches(new URL(p.pair.api).hostname))) await refreshRules(p);
    }
  });
});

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
    if (!updated.enabled || !updated.preserveCookies) {
      serialize(async () => {
        for (const p of previews.values()) {
          if (!updated.enabled || p.trusted) await close(p.tabId, true);
        }
      });
    }
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !info.linkUrl || !tab || typeof tab.id !== 'number') {
    return;
  }
  const url = getPreviewableUrl(info.linkUrl, info.linkUrl, null, false);
  if (!url || !(await getSettings()).enabled) return;
  chrome.tabs
    .sendMessage(tab.id, { action: 'OPEN_PEEK_MODAL', url }, { frameId: 0 })
    .catch(() => {
      openInFullTab(url, tab).catch(() => {});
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
  if (typeof targetTabId !== 'number' || !(await getSettings()).enabled) return;

  chrome.tabs
    .sendMessage(targetTabId, { action: 'PEEK_COMMAND', command }, { frameId: 0 })
    .catch(() => {});
});

chrome.tabs.onRemoved.addListener(tabId => {
  serialize(async () => {
    await close(tabId);
    await session.remove('scroll:' + tabId);
    for (const p of previews.values()) {
      if (p.native?.tabId === tabId) await close(p.tabId, true);
    }
  });
});

chrome.tabs.onReplaced.addListener((_, oldTabId) => serialize(() => close(oldTabId)));

// A full reload has a new document ID even if the URL stays the same.
// A subframe navigation must never trigger top-level cleanup.
chrome.webNavigation.onCommitted.addListener(details => {
  serialize(async () => {
    const p = previews.get(details.tabId);
    if (!p) return;
    if (details.frameId === 0) {
      if (p.owner !== details.documentId) await close(p.tabId);
      return;
    }
    if (p.native || (p.trusted && !p.hostDoc) || details.frameId !== p.frameId ||
        details.documentId === p.frameDoc) return;
    if (!webUrl(details.url) || (p.trusted && new URL(details.url).origin !== p.pair.to)) {
      await close(p.tabId, true);
      return;
    }
    p.frameDoc = details.documentId;
    recordFrameUrl(p, details.url);
    await save(p);
    if (p.trusted) await refreshRules(p);
    void tell(p.tabId, p.frameDoc, { action: 'ATTACH_FRAME' });
  });
});
