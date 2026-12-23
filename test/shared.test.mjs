import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ShiftViewShared = require('../shared.js');

const {
  DEFAULT_SETTINGS,
  normalizeSettings,
  matchesClickTrigger,
  unwrapRedirectUrl,
  getPreviewableUrl,
  trustPair, samePair, webUrl,
  formatDisplayAddress,
  formatTriggerLabel,
} = ShiftViewShared;

test('normalizeSettings applies defaults and never leaves zero triggers active', () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);

  const cleared = normalizeSettings({
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    middleClick: false,
  });
  assert.equal(cleared.modifiers.shift, true);

  const middleOnly = normalizeSettings({
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    middleClick: true,
  });
  assert.equal(middleOnly.modifiers.shift, false);
  assert.equal(middleOnly.middleClick, true);
});

test('matchesClickTrigger enforces exact modifier match and middle-click', () => {
  const shiftDefault = normalizeSettings(null);
  assert.equal(
    matchesClickTrigger({ button: 0, shiftKey: true, altKey: false, ctrlKey: false, metaKey: false }, shiftDefault),
    true
  );
  assert.equal(
    matchesClickTrigger({ button: 0, shiftKey: true, altKey: false, ctrlKey: false, metaKey: true }, shiftDefault),
    false
  );
  assert.equal(
    matchesClickTrigger({ button: 1, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }, shiftDefault),
    false
  );

  const withMiddle = normalizeSettings({ middleClick: true });
  assert.equal(
    matchesClickTrigger({ button: 1, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }, withMiddle),
    true
  );
});

test('unwrapRedirectUrl unwraps Gmail and Slack safe redirect links', () => {
  assert.equal(
    unwrapRedirectUrl('https://www.google.com/url?q=https%3A%2F%2Fvercel.com%2Fteam%2Fproj&sa=D'),
    'https://vercel.com/team/proj'
  );
  assert.equal(
    unwrapRedirectUrl('https://slack-redir.net/link?url=https%3A%2F%2Fgithub.com%2Forg%2Frepo'),
    'https://github.com/org/repo'
  );
  assert.equal(
    unwrapRedirectUrl('https://vercel.com/team/proj'),
    'https://vercel.com/team/proj'
  );
});

test('getPreviewableUrl validates http(s) links and ignores non-http, download, and same-page hashes', () => {
  const page = 'https://mail.google.com/mail/u/0/#inbox';
  assert.equal(
    getPreviewableUrl(
      'https://www.google.com/url?q=https%3A%2F%2Fvercel.com%2Fdashboard',
      'https://www.google.com/url?q=https%3A%2F%2Fvercel.com%2Fdashboard',
      page,
      false
    ),
    'https://vercel.com/dashboard'
  );
  assert.equal(getPreviewableUrl('#sent', `${page}`, page, false), null);
  assert.equal(getPreviewableUrl('mailto:hi@example.com', 'mailto:hi@example.com', page, false), null);
  assert.equal(getPreviewableUrl('https://vercel.com/file.zip', 'https://vercel.com/file.zip', page, true), null);
});

test('grants bind exact HTTPS source and destination origins including ports', () => {
  const pair = trustPair('https://ISSUES.example:443/a', 'https://alpha.vercel.app/branch');
  assert.deepEqual(pair, { from: 'https://issues.example', to: 'https://alpha.vercel.app' });
  assert.ok(samePair(pair, trustPair('https://issues.example/b', 'https://alpha.vercel.app/next')));
  for (const url of ['https://beta.vercel.app', 'https://alpha.vercel.app:444', 'https://sub.alpha.vercel.app']) {
    assert.equal(samePair(pair, trustPair(pair.from, url)), false);
  }
  assert.equal(samePair(pair, trustPair(pair.to, pair.from)), false);
  assert.equal(trustPair('http://issues.example', pair.to), null);
  assert.equal(trustPair(pair.from, 'http://alpha.vercel.app'), null);
});

test('only canonical Arkham app deployment hosts offer API sign-in', () => {
  const source = 'https://start.test';
  const deployment = 'https://arkham-git-branch.vercel.arkm.com';
  assert.equal(trustPair(source, deployment + '/explorer').api, 'https://api.arkm.com');
  for (const other of [deployment + ':444', deployment + '.test', 'https://storybook-git-main.vercel.arkm.com',
    'https://child.arkham-git-branch.vercel.arkm.com', 'https://arkham-git-branch.vercel.app',
    'https://arkham-public.arkm.com', 'https://api.arkm.com']) {
    assert.equal(trustPair(source, other).api, undefined);
  }
});

test('reject credentials, local schemes and malformed links even after redirect unwrapping', () => {
  for (const url of ['file:///tmp', 'javascript:void(0)', 'https://user:pass@example.com/', 'not a URL']) {
    assert.equal(webUrl(url), null);
  }
  const wrapped = 'https://slack-redir.net/link?url=https%3A%2F%2Fuser%40example.com';
  assert.equal(getPreviewableUrl(wrapped, wrapped), null);
});

test('formatDisplayAddress and formatTriggerLabel format cleanly', () => {
  assert.deepEqual(formatDisplayAddress('https://www.vercel.com/team/app', 'Deployments'), {
    host: 'vercel.com',
    detail: 'Deployments',
  });
  assert.deepEqual(formatDisplayAddress('https://vercel.com/team/app', ''), {
    host: 'vercel.com',
    detail: '/team/app',
  });
  assert.equal(formatTriggerLabel(DEFAULT_SETTINGS, true), '⇧ Shift + Click');
});
