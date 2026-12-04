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
  buildCookieRuleGroups,
  isLikelySameSite,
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

test('buildCookieRuleGroups separates host-only cookies from parent domain cookies and drops invalid header values', () => {
  const groups = buildCookieRuleGroups('app.vercel.com', [
    { name: 'host_tok', value: 'abc', hostOnly: true, domain: 'app.vercel.com' },
    { name: 'authorization', value: 'xyz', hostOnly: false, domain: '.vercel.com' },
    { name: 'bad_crlf', value: 'a\r\nb', hostOnly: true, domain: 'app.vercel.com' },
    { name: 'bad_unicode', value: 'hi🚀', hostOnly: false, domain: '.vercel.com' },
  ]);

  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0], {
    domain: 'app.vercel.com',
    cookieHeader: 'host_tok=abc; authorization=xyz',
    priority: 3,
  });
  assert.deepEqual(groups[1], {
    domain: 'vercel.com',
    cookieHeader: 'authorization=xyz',
    priority: 2,
  });
});

test('isLikelySameSite distinguishes same-site vs cross-site URLs', () => {
  assert.equal(isLikelySameSite('https://mail.google.com/mail', 'https://docs.google.com/doc'), true);
  assert.equal(isLikelySameSite('https://vercel.com/a', 'https://vercel.com/b'), true);
  assert.equal(isLikelySameSite('https://mail.google.com/mail', 'https://vercel.com/dashboard'), false);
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
