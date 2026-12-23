import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';

const host = 'chrome-extension://shiftview/';
const site = 'https://start.test/';
const target = 'https://preview.test/App';
const once = 'a'.repeat(24);
const next = 'b'.repeat(24);
const tab = { id: 10, url: site, windowId: 2 };
const owner = { id: 'shiftview', tab, frameId: 0, documentId: 'page', url: site };
const cookie = { name: 'test', value: 'dummy', domain: 'preview.test', path: '/', storeId: '0', hostOnly: true };
const event = () => {
  const listeners = new Set();
  return {
    addListener: fn => listeners.add(fn),
    removeListener: fn => listeners.delete(fn),
    emit: (...args) => [...listeners].forEach(fn => fn(...args)),
  };
};

function storage() {
  const data = {};
  return {
    get: async key => structuredClone(key == null ? data : { [key]: data[key] }),
    set: async values => Object.assign(data, structuredClone(values)),
    remove: async key => { delete data[key]; },
    setAccessLevel: async () => {},
  };
}

function fixture() {
  let rules = [];
  const chrome = {
    storage: { sync: storage(), local: storage(), session: storage(), onChanged: event() },
    runtime: {
      id: 'shiftview', getURL: name => host + name, onInstalled: event(), onStartup: event(), onMessage: event(),
    },
    webNavigation: {
      getFrame: async ({ frameId }) => frameId === 0
        ? { documentLifecycle: 'active', url: site, documentId: 'page' }
        : { documentId: 'child', parentDocumentId: 'wrapper' },
      onCommitted: event(),
    },
    commands: { onCommand: event() },
    contextMenus: { onClicked: event() },
    cookies: {
      onChanged: event(), getAll: async () => [cookie],
      getAllCookieStores: async () => [{ id: '0', tabIds: [10] }],
    },
    tabs: { onRemoved: event(), onReplaced: event(), onUpdated: event(), sendMessage: async () => {} },
    declarativeNetRequest: {
      getSessionRules: async () => rules,
      updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => {
        rules = rules.filter(rule => !removeRuleIds.includes(rule.id)).concat(addRules);
      },
    },
  };
  const context = vm.createContext({ chrome, URL, crypto: webcrypto, setTimeout, clearTimeout, console });
  const run = name => vm.runInContext(readFileSync(new URL('../' + name, import.meta.url), 'utf8'), context);
  context.self = context;
  context.importScripts = (...files) => files.forEach(run);
  run('background.js');
  const send = (action, fields, sender = owner) => new Promise(resolve => {
    chrome.runtime.onMessage.emit({ action, ...fields }, sender, resolve);
  });
  const flush = () => vm.runInContext('queue', context);
  const begin = (url = target) => send('PREPARE_PEEK_IFRAME', { token: once, url });
  const grant = (url = target) => send('PREPARE_PEEK_IFRAME', { token: next, previous: once, url, consent: 'once' });
  const attach = async (url = target) => {
    const approved = await grant(url);
    return send('HOST_READY', { token: approved.src.split('#')[1] }, {
      ...owner, frameId: 1, documentId: 'wrapper', url: approved.src, origin: host.slice(0, -1),
    });
  };
  const end = (token = next) => send('CLOSE_PEEK_IFRAME', { token });
  return { chrome, begin, attach, grant, send, end, flush, restore: context.restore, rules: () => rules };
}

test('ordinary requests never access cookies or install rules, and consent cannot switch destinations', async () => {
  const { begin, chrome, rules, grant, send } = fixture();
  let reads = 0;
  chrome.cookies.getAll = async () => { reads++; return []; };
  assert.equal((await begin()).trusted, false);
  assert.equal((await grant('https://other.test/')).ok, false);
  assert.equal((await send('CHANGE_TRUST', { pair: { from: 'https://start.test', to: 'https://preview.test' } })).ok, false);
  assert.equal(reads, 0);
  assert.equal(rules().length, 0);
});

async function openRedirect(entry, url, enabled = true) {
  const f = fixture();
  const { chrome, send, begin } = f;
  const reads = [], opened = [], removed = [], reports = [];
  if (!enabled) await chrome.storage.sync.set({ shiftViewSettings: { preserveCookies: false } });
  const getFrame = chrome.webNavigation.getFrame;
  chrome.webNavigation.getFrame = async details => details.frameId === 2
    ? { documentId: 'redirect', parentDocumentId: 'page' } : getFrame(details);
  chrome.tabs.sendMessage = async (_, message) => reports.push(message);
  chrome.tabs.create = async options => { opened.push(options); return { id: 88 }; };
  chrome.tabs.remove = async id => removed.push(id);
  chrome.cookies.getAll = async query => {
    reads.push(query.url);
    return opened.length ? [{ name: '_vercel_jwt' }] : [];
  };
  const frame = await begin(entry);
  const sender = { ...owner, frameId: 2, documentId: 'redirect', url, origin: new URL(url).origin };
  assert.ok((await send('FRAME_READY', { key: frame.name.split(':')[1] }, sender)).ok);
  assert.ok((await send('FRAME_EVENT', { type: 'info', url, title: 'Login' }, sender)).ok);
  return { ...f, reads, opened, removed, report: reports.at(-1) };
}

test('a custom deployment redirected to Vercel gets a prompt before any sign-in activity', async () => {
  const entry = 'https://feature.vercel.example.test/app';
  const login = 'https://vercel.com/login?next=https://other.test/';
  const f = await openRedirect(entry, login);
  assert.equal(f.report.vercelLogin, true);
  assert.equal(f.report.url, entry);
  assert.ok(!JSON.stringify(await f.chrome.storage.session.get(null)).includes(login));
  assert.equal(f.rules().length, 0);
  assert.equal(f.reads.length + f.opened.length, 0);
  assert.equal((await f.grant(login)).ok, false);
  assert.equal((await f.grant('https://other.test/')).ok, false);
  assert.equal((await f.grant(entry)).trusted, true);
  assert.deepEqual(f.opened.map(t => [t.url, t.active]), [[entry, false]]);
  assert.deepEqual(f.removed, [88]);
  assert.ok(f.reads.length && f.reads.every(url => url === entry));
  await f.end();
  assert.equal((await f.begin(entry)).trusted, false);
});

test('direct logins, lookalikes, non-login pages and paused trust do not trigger Vercel recovery', async () => {
  const login = 'https://vercel.com/login';
  for (const [entry, landing, enabled] of [
    [login, login], [target, 'https://vercel.com.example.test/login'],
    [target, 'https://vercel.com:9443/login'], [target, 'http://vercel.com/login'],
    [target, 'https://vercel.com/dashboard'], [target, login, false],
  ]) {
    const f = await openRedirect(entry, landing, enabled);
    assert.equal(f.report.vercelLogin, false);
    assert.equal(f.report.url, landing);
    if (enabled !== false) assert.ok((await f.grant(entry)).ok);
    assert.equal(f.opened.length + f.reads.length, 0);
  }
});

test('closing during a slow cookie lookup cannot leave late rules behind', async () => {
  const { begin, attach, chrome, end, rules } = fixture();
  let started, finish;
  const waiting = new Promise(resolve => { started = resolve; });
  chrome.cookies.getAll = () => new Promise(resolve => { finish = resolve; started(); });
  await begin();
  const pending = attach();
  await waiting;
  const closed = end();
  finish([cookie]);
  await Promise.all([pending, closed]);
  assert.equal(rules().length, 0);
  assert.deepEqual(await chrome.storage.session.get(null), {});
  assert.equal((await begin()).trusted, false);
});

test('closing during Vercel authorization cancels the temporary tab and the pending preview', async () => {
  const { begin, grant, chrome, end, rules } = fixture();
  let created, finish;
  const removed = [];
  const waiting = new Promise(resolve => { created = resolve; });
  chrome.tabs.create = () => new Promise(resolve => { finish = resolve; created(); });
  chrome.tabs.remove = async id => removed.push(id);
  const url = 'https://feature.vercel.app/';
  await begin(url);
  const pending = grant(url);
  await waiting;
  await end();
  finish({ id: 33 });
  assert.equal((await pending).ok, false);
  assert.deepEqual(removed, [33]);
  assert.equal(rules().length, 0);
});

test('stale close, wrong frame and cookie deletion are isolated from the new preview', async () => {
  const { begin, attach, send, chrome, end, rules, flush } = fixture();
  await begin();
  const result = await attach();
  assert.ok(result.ok);
  assert.equal((await end(once)).ok, false);
  assert.equal((await send('FRAME_READY', { key: 'wrong' }, { ...owner, frameId: 2, documentId: 'child' })).ok, false);
  assert.equal((await send('FRAME_EVENT', { type: 'close' }, owner)).ok, false);
  assert.equal(rules().length, 2);
  chrome.cookies.getAll = async () => [];
  chrome.cookies.onChanged.emit({ cookie, removed: true });
  await flush();
  assert.ok(rules().length === 1 && rules()[0].action.responseHeaders);
  await end();
  chrome.cookies.onChanged.emit({ cookie });
  await flush();
  assert.equal(rules().length, 0);
});

for (const [reason, trigger] of Object.entries({
  reload: chrome => chrome.webNavigation.onCommitted.emit({ tabId: tab.id, frameId: 0, documentId: 'reloaded', url: site }),
  disabled: chrome => chrome.storage.onChanged.emit({ shiftViewSettings: { newValue: { enabled: false } } }, 'sync'),
  paused: chrome => chrome.storage.onChanged.emit({ shiftViewSettings: { newValue: { preserveCookies: false } } }, 'sync'),
  removed: chrome => chrome.tabs.onRemoved.emit(tab.id),
})) {
  test('clear active rules on ' + reason, async () => {
    const { begin, attach, chrome, rules, flush } = fixture();
    await begin();
    assert.ok((await attach()).ok);
    assert.equal(rules().length, 2);
    trigger(chrome);
    await flush();
    assert.equal(rules().length, 0);
    assert.deepEqual(await chrome.storage.session.get(null), {});
  });
}

test('worker startup reclaims rules for a missing preview frame', async () => {
  const { begin, attach, chrome, rules, restore } = fixture();
  await begin();
  assert.ok((await attach()).ok);
  assert.equal(rules().length, 2);
  await restore();
  assert.equal(rules().length, 0);
  assert.deepEqual(await chrome.storage.session.get(null), {});
});

test('an active authorized frame survives worker startup and closes normally', async () => {
  const { begin, attach, send, end, rules, restore } = fixture();
  await begin();
  const result = await attach();
  const child = { ...owner, frameId: 2, documentId: 'child', url: target };
  assert.ok((await send('FRAME_READY', { key: result.name.split(':')[1] }, child)).ok);
  await restore();
  assert.equal(rules().length, 2);
  await end();
  assert.equal(rules().length, 0);
});

const deployment = 'https://arkham-git-branch.vercel.arkm.com';
const api = 'https://api.arkm.com';
const approveDeployment = async (f, consent = 'once') => {
  const approved = await f.send('PREPARE_PEEK_IFRAME', {
    token: next, previous: once, url: deployment, consent, api,
  });
  assert.ok(approved.trusted);
  return f.send('HOST_READY', { token: approved.src.split('#')[1] }, {
    ...owner, frameId: 1, documentId: 'wrapper', url: approved.src, origin: host.slice(0, -1),
  });
};

test('API access requires new, deployment-specific consent and ignores old popup requests', async () => {
  const f = fixture();
  const reads = [];
  f.chrome.cookies.getAll = async query => { reads.push(query); return []; };
  const old = { from: new URL(site).origin, to: deployment };
  await f.chrome.storage.local.set({ shiftViewTrustedPairs: [old] });
  const initial = await f.begin(deployment);
  assert.equal(initial.trusted, false);
  assert.equal(initial.api, api);
  assert.equal((await f.grant(deployment)).ok, false);
  assert.equal((await f.send('PREPARE_PEEK_IFRAME', {
    token: next, previous: once, url: deployment, consent: 'once', api: 'https://other.test',
  })).ok, false);
  assert.equal(reads.length, 0);
  const attached = await approveDeployment(f);
  assert.deepEqual(reads.map(r => [r.url, r.name, r.storeId]), [
    [deployment + '/', undefined, '0'], [api + '/', 'arkham_session', '0'],
  ]);
  const sender = { ...owner, tab: { ...tab, active: true }, frameId: 2, documentId: 'child', url: deployment };
  assert.ok((await f.send('FRAME_READY', { key: attached.name.split(':')[1] }, sender)).ok);
  assert.equal((await f.send('FRAME_EVENT', { type: 'lookup-sign-in' }, sender)).ok, false);
  await f.end();
  assert.equal((await f.begin(deployment)).trusted, false);
  await approveDeployment(f, 'always');
  await f.end();
  assert.equal((await f.begin(deployment)).trusted, true);
  assert.equal((await f.begin('https://arkham-other.vercel.arkm.com/')).trusted, false);
  const popup = { id: owner.id, url: host + 'popup.html' };
  assert.equal((await f.send('CHANGE_TRUST', { pair: old, remove: true }, popup)).ok, true);
  assert.equal((await f.begin(deployment)).trusted, false);
});

test('API rule follows session changes in the same store, without persisting credentials', async () => {
  const f = fixture();
  const session = { ...cookie, domain: 'api.arkm.com', name: 'arkham_session', value: 'dummy-session',
    secure: true, httpOnly: true };
  let signedIn = true;
  f.chrome.cookies.getAll = async ({ url }) => signedIn && url === api + '/' ? [session] : [];
  await f.begin(deployment);
  assert.ok((await approveDeployment(f)).ok);
  assert.equal(f.rules().length, 2);
  assert.ok(!JSON.stringify(await f.chrome.storage.session.get(null)).includes(session.value));
  signedIn = false;
  f.chrome.cookies.onChanged.emit({ cookie: { ...session, storeId: '1' }, removed: true });
  await f.flush();
  assert.equal(f.rules().length, 2);
  f.chrome.cookies.onChanged.emit({ cookie: session, removed: true });
  await f.flush();
  assert.equal(f.rules().length, 1);
  signedIn = true;
  f.chrome.cookies.onChanged.emit({ cookie: session });
  await f.flush();
  assert.equal(f.rules().length, 2);
  await f.end();
  assert.equal(f.rules().length, 0);
});

test('Storybook recovery needs a live approved manager and a failed direct child', async () => {
  const { chrome, begin, attach, send, rules, end } = fixture();
  await begin();
  const result = await attach();
  const child = { ...owner, tab: { ...tab, active: true }, frameId: 2, documentId: 'child', url: target };
  assert.ok((await send('FRAME_READY', { key: result.name.split(':')[1] }, child)).ok);
  const manager = { frameId: 2, documentId: 'child', parentDocumentId: 'wrapper',
    url: target + '?path=/story/button', documentLifecycle: 'active' };
  const canvas = { parentFrameId: 2, parentDocumentId: 'child', errorOccurred: true, url: 'https://login.test/' };
  const report = (sender = child) => send('FRAME_EVENT', { type: 'blocked-canvas', url: canvas.url }, sender);
  const opened = [];
  chrome.windows = {
    get: async () => ({ focused: true, left: 0, top: 0, width: 1200, height: 800 }),
    create: async options => {
      opened.push({ url: options.url, ruleCount: rules().length });
      return { id: 3, tabs: [{ id: 33 }] };
    },
  };
  chrome.tabs.get = async () => null;
  assert.equal((await send('BLOCKED', { token: next })).ok, false);
  assert.equal((await report({ ...child, documentId: 'old' })).ok, false);
  for (const frames of [
    [manager, { ...canvas, errorOccurred: false }],
    [manager, { ...canvas, parentDocumentId: 'other' }],
    [{ ...manager, documentLifecycle: 'cached' }, canvas],
    [{ ...manager, url: 'https://other.test/' }, canvas],
  ]) {
    chrome.webNavigation.getAllFrames = async () => frames;
    assert.equal((await report()).ok, false);
    assert.equal(rules().length, 2);
  }
  chrome.webNavigation.getAllFrames = async () => [manager, canvas];
  assert.ok((await report()).ok);
  assert.equal((await report()).ok, false);
  assert.deepEqual(opened, [{ url: manager.url, ruleCount: 0 }]);
  await end();
});
