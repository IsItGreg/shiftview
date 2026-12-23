import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { framingRule, cookieRules, arkhamReadRules } = createRequire(import.meta.url)('../rules.js');
const origin = 'https://feature.example.com:8443';
const dest = origin + '/App/a';
const base = { name: 'demo', value: 'one', domain: 'feature.example.com', hostOnly: true,
  storeId: '0', path: '/', secure: true };
const matches = (rule, url) => new RegExp(rule.condition.regexFilter).test(url);

test('framing exemption is for the extension load in one tab and preserves CSP and isolation', () => {
  const rule = framingRule(42, origin, 'shiftview');
  assert.deepEqual(rule.action.responseHeaders, [{ header: 'x-frame-options', operation: 'remove' }]);
  assert.deepEqual(rule.condition.initiatorDomains, ['shiftview']);
  assert.deepEqual(rule.condition.resourceTypes, ['sub_frame']);
  assert.deepEqual(rule.condition.tabIds, [42]);
  assert.equal(matches(rule, dest), true);
  for (const invalid of ['http://feature.example.com:8443', 'https://sub.feature.example.com:8443',
    'https://feature.example.com', 'https://feature.example.com.attacker.test:8443',
    'https://featureXexample.com:8443', 'https://feature.example.com:8444']) {
    assert.equal(matches(rule, invalid + '/App/a'), false);
  }
  assert.throws(() => framingRule(-1, origin, 'shiftview'));
  assert.throws(() => framingRule(1, 'http://feature.example.com', 'shiftview'));
});

test('only in-scope cookies are considered and never copied to sibling hosts', () => {
  const cookies = [
    base, { ...base, name: 'domain', domain: '.example.com', hostOnly: false },
    { ...base, storeId: '1' }, { ...base, partitionKey: { topLevelSite: 'https://unrelated.test' } },
    { ...base, domain: 'example.com' }, { ...base, domain: '.ample.com', hostOnly: false },
    { ...base, name: 'a;b' }, { ...base, value: 'a\r\nb' }, { ...base, value: 'hi🚀' },
    { ...base, path: '/Accounts' }, { ...base, expirationDate: 100 }, { ...base, value: 'a;b' },
  ];
  const [rule, extra] = cookieRules(42, dest, '0', cookies);
  assert.equal(extra, undefined);
  assert.deepEqual(rule.condition.tabIds, [42]);
  assert.equal(rule.condition.domainType, 'firstParty');
  assert.deepEqual(rule.condition.initiatorDomains, ['feature.example.com']);
  assert.ok(!rule.condition.resourceTypes.includes('main_frame'));
  assert.ok(!rule.condition.resourceTypes.includes('sub_frame'));
  assert.equal(rule.action.requestHeaders[0].value, 'demo=one; domain=one');
  assert.equal(matches(rule, 'https://sibling.example.com:8443/'), false);
  assert.equal(matches(rule, 'https://child.feature.example.com:8443/'), false);
  assert.equal(matches(rule, 'http://feature.example.com:8443/'), false);
  assert.deepEqual(cookieRules(42, dest, undefined, cookies), []);
  assert.throws(() => cookieRules(-1, dest, '0', cookies));
});

test('Arkham session stays on the exact API host for GET fetches from the approved app in one tab', () => {
  const pair = { to: 'https://arkham-git-branch.vercel.arkm.com', api: 'https://api.arkm.com' };
  const session = { ...base, name: 'arkham_session', domain: '.arkm.com', httpOnly: true, hostOnly: false };
  const cookies = [session, ...[
    { name: '_vercel_jwt' }, { domain: 'arkham-git-branch.vercel.arkm.com' }, { storeId: '2' },
    { partitionKey: {} }, { secure: false }, { httpOnly: false }, { path: '/user' }, { expirationDate: 1 },
  ].map(fields => ({ ...session, ...fields }))];
  const [rule, extra] = arkhamReadRules(10, pair, '0', cookies);
  assert.equal(extra, undefined);
  assert.equal(rule.action.requestHeaders[0].value, 'arkham_session=one');
  assert.deepEqual(rule.condition.initiatorDomains, [new URL(pair.to).hostname]);
  assert.deepEqual(rule.condition.tabIds, [10]);
  assert.deepEqual(rule.condition.resourceTypes, ['xmlhttprequest']);
  assert.deepEqual(rule.condition.requestMethods, ['get']);
  assert.equal(rule.condition.domainType, 'firstParty');
  assert.ok(matches(rule, pair.api + '/balances/entity/binance'));
  for (const host of ['https://api.arkm.com.evil.test/', 'http://api.arkm.com/', 'https://api.arkm.com:8443/',
    'https://child.api.arkm.com/', pair.to + '/', 'https://other.arkm.com/']) assert.ok(!matches(rule, host));
  assert.deepEqual(arkhamReadRules(10, { ...pair, api: 'https://other.arkm.com' }, '0', cookies), []);
  assert.deepEqual(arkhamReadRules(10, pair, undefined, cookies), []);
});

test('path rules respect case, boundaries, duplicate names and metacharacters', () => {
  const [root, app] = cookieRules(7, dest, '0', [base, { ...base, path: '/App', value: 'two' }]);
  assert.equal(root.action.requestHeaders[0].value, 'demo=one');
  assert.equal(app.action.requestHeaders[0].value, 'demo=two; demo=one');
  assert.ok(app.priority > root.priority);
  assert.equal(app.condition.isUrlFilterCaseSensitive, true);
  for (const path of ['/App', '/App?b=2', '/App/child']) assert.ok(matches(app, origin + path));
  for (const path of ['/app', '/Apple', '/App%2fa']) assert.ok(!matches(app, origin + path));
  const [literal] = cookieRules(7, origin + '/a.b/c', '0', [{ ...base, path: '/a.b/' }]);
  assert.ok(!matches(literal, origin + '/axb/c'));
});
