// Only loaded by the worker. Never return rule data to a content script.
(function (root) {
  'use strict';

  function escapeRegex(value) {
    return value.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  }

  // A requestDomains entry also matches all subdomains. Match the canonical
  // protocol, hostname, port and path explicitly, including cookie path boundaries.
  function condition(tabId, origin, path = '/') {
    if (!Number.isInteger(tabId) || tabId < 0 || new URL(origin).origin !== origin ||
        !origin.startsWith('https://')) throw new Error('Invalid preview scope');
    return {
      tabIds: [tabId],
      regexFilter: '^' + escapeRegex(origin + path) + (path.endsWith('/') ? '' : '([/?]|$)'),
      isUrlFilterCaseSensitive: true,
    };
  }

  function framingRule(tabId, origin, extensionId) {
    return {
      priority: 1,
      action: {
        type: 'modifyHeaders',
        responseHeaders: [{ header: 'x-frame-options', operation: 'remove' }],
      },
      condition: {
        ...condition(tabId, origin),
        initiatorDomains: [extensionId],
        resourceTypes: ['sub_frame'],
      },
    };
  }

  function pathMatches(path, request) {
    return request === path || request.startsWith(path.endsWith('/') ? path : path + '/');
  }

  // Chrome selected these cookies for the exact URL and store. Recheck the
  // attributes before building the (more narrowly scoped) subresource rules.
  function cookieRules(tabId, url, storeId, cookies) {
    const { origin, hostname, pathname } = new URL(url);
    const valid = cookies.filter(c => {
      if (!c || c.partitionKey || c.storeId !== storeId || !storeId) return false;
      const domain = (c.domain || '').replace(/^\./, '').toLowerCase();
      if (!domain || (hostname !== domain && (c.hostOnly || !hostname.endsWith('.' + domain)))) return false;
      if (c.expirationDate != null && c.expirationDate <= Date.now() / 1000) return false;
      return typeof c.path === 'string' && c.path.startsWith('/') && pathMatches(c.path, pathname) &&
        typeof c.name === 'string' && /^[!#$%&'*+\-.^_\x60|~0-9A-Za-z]+$/.test(c.name) &&
        typeof c.value === 'string' && !/[^\x20-\x7e]|;/.test(c.value);
    });
    const paths = [...new Set(valid.map(c => c.path))].sort((a, b) => a.length - b.length);
    if (paths.length > 32) return [];
    return paths.map((path, index) => {
      const value = valid.filter(c => pathMatches(c.path, path))
        .sort((a, b) => b.path.length - a.path.length)
        .map(c => c.name + '=' + c.value).join('; ');
      return {
        priority: 2 + index,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [{ header: 'cookie', operation: 'set', value }],
        },
        condition: {
          ...condition(tabId, origin, path),
          initiatorDomains: [hostname],
          domainType: 'firstParty',
          resourceTypes: ['xmlhttprequest', 'script', 'image', 'font', 'stylesheet', 'media'],
        },
      };
    });
  }

  // Only the API's own session cookie is eligible. Never copy the deployment's
  // cookies to its API. Leave preflights, writes and non-fetch requests alone.
  function arkhamReadRules(tabId, pair, storeId, cookies) {
    if (pair.api !== 'https://api.arkm.com') return [];
    const session = cookies.filter(c => c.name === 'arkham_session' && c.secure && c.httpOnly && c.path === '/');
    return cookieRules(tabId, pair.api + '/', storeId, session).map(rule => ({
      ...rule,
      condition: {
        ...rule.condition,
        initiatorDomains: [new URL(pair.to).hostname],
        resourceTypes: ['xmlhttprequest'],
        requestMethods: ['get'],
      },
    }));
  }

  const api = { framingRule, cookieRules, arkhamReadRules };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ShiftViewRules = api;
})(globalThis);
