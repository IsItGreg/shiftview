(function () {
  'use strict';

  const {
    STORAGE_KEYS,
    secureOrigin,
    trustPair,
    normalizeSettings,
    hasAnyModifier,
    formatTriggerLabel,
  } = window.ShiftViewShared;

  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

  const MOD_LABELS = isMac
    ? { shift: '⇧ Shift', alt: '⌥ Opt', ctrl: '⌃ Ctrl', meta: '⌘ Cmd' }
    : { shift: 'Shift', alt: 'Alt', ctrl: 'Ctrl', meta: 'Meta' };

  const elEnabled = document.getElementById('enabled');
  const elControls = document.getElementById('controls');
  const elTriggerPreview = document.getElementById('trigger-preview');
  const elMiddleClick = document.getElementById('middle-click');
  const elClickBackdrop = document.getElementById('click-backdrop');
  const elBlurBackdrop = document.getElementById('blur-backdrop');
  const elEscapeToClose = document.getElementById('escape-to-close');
  const elPreserveCookies = document.getElementById('preserve-cookies');
  const elOpenShortcuts = document.getElementById('open-shortcuts');
  const elKeyPromote = document.getElementById('key-promote');
  const elKeyCopy = document.getElementById('key-copy');
  const elKeyClose = document.getElementById('key-close');
  const modButtons = Array.from(document.querySelectorAll('.mod-btn'));
  const sizeButtons = Array.from(document.querySelectorAll('.seg-btn'));

  const siteList = document.getElementById('pairs');
  const siteForm = document.getElementById('add-site');
  const destination = document.getElementById('destination');
  const siteStatus = document.getElementById('trust-status');
  let source = null;
  let settings = normalizeSettings(null);

  async function updateTrust(pair, remove) {
    const result = await chrome.runtime.sendMessage({ action: 'CHANGE_TRUST', pair, remove }).catch(() => null);
    siteStatus.textContent = result?.ok ? '' : 'Could not update trusted sites. Please try again.';
    if (result?.ok) destination.value = '';
  }

  function renderPairs(pairs = []) {
    document.getElementById('site-count').textContent = '(' + pairs.length + ')';
    siteList.replaceChildren();
    for (const pair of pairs) {
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = new URL(pair.from).host + ' → ' + new URL(pair.to).host;
      if (pair.api) label.textContent += ' + ' + new URL(pair.api).host + ' (GET)';
      const button = document.createElement('button');
      button.className = 'link-btn';
      button.textContent = 'Remove';
      button.setAttribute('aria-label', 'Remove ' + label.textContent);
      button.addEventListener('click', () => updateTrust(pair, true));
      row.append(label, button);
      siteList.append(row);
    }
  }

  function enteredPair() {
    const input = destination.value.trim();
    return trustPair(source, input.includes('://') ? input : 'https://' + input);
  }

  destination.addEventListener('input', () => {
    const pair = enteredPair();
    siteStatus.textContent = pair?.api ? 'Also use your Arkham session for GET requests from this deployment to ' +
      new URL(pair.api).host + '.' : '';
  });

  siteForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = destination.value.trim();
    const pair = enteredPair();
    if (!pair || /[\\*?#]/.test(input) || new URL(pair.to).hostname.endsWith('.') ||
        /\//.test(input.replace(/^https:\/\//i, '').replace(/\/$/, ''))) {
      siteStatus.textContent = 'Enter one HTTPS hostname without a path or wildcard.';
      return;
    }
    updateTrust(pair, false);
  });

  chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    source = secureOrigin(tab?.url);
    if (source) document.getElementById('source').textContent = new URL(source).host;
    render();
  });
  chrome.storage.local.get(STORAGE_KEYS.TRUSTED).then(data => renderPairs(data[STORAGE_KEYS.TRUSTED]));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[STORAGE_KEYS.TRUSTED]) renderPairs(changes[STORAGE_KEYS.TRUSTED].newValue);
  });

  for (const btn of modButtons) {
    btn.textContent = MOD_LABELS[btn.dataset.mod] || btn.dataset.mod;
  }

  function render() {
    elEnabled.checked = settings.enabled;
    elControls.classList.toggle('disabled', !settings.enabled);
    elTriggerPreview.textContent = formatTriggerLabel(settings, isMac);

    for (const btn of modButtons) {
      const active = Boolean(settings.modifiers[btn.dataset.mod]);
      btn.setAttribute('aria-pressed', String(active));
    }

    for (const btn of sizeButtons) {
      btn.classList.toggle('active', btn.dataset.size === settings.sizePreset);
    }

    elMiddleClick.checked = settings.middleClick;
    elClickBackdrop.checked = settings.clickBackdropToClose;
    elBlurBackdrop.checked = settings.blurBackdrop;
    elEscapeToClose.checked = settings.escapeToClose;
    elPreserveCookies.checked = settings.preserveCookies;
    siteForm.hidden = !source || !settings.preserveCookies;
    siteStatus.textContent = !settings.preserveCookies ? 'Trusted previews are paused.' :
      !source ? 'Visit an HTTPS page to add a trusted destination.' : '';
  }

  function save(next) {
    settings = normalizeSettings(next);
    render();
    chrome.storage.sync.set({ [STORAGE_KEYS.SETTINGS]: settings });
  }

  function setKeysElement(container, bindings) {
    container.textContent = '';
    bindings.forEach((binding, idx) => {
      if (idx > 0) {
        container.appendChild(document.createTextNode(' / '));
      }
      const kbd = document.createElement('kbd');
      kbd.textContent = binding;
      container.appendChild(kbd);
    });
  }

  function loadShortcuts() {
    const fallbackPromote = isMac ? ['⌥⏎', '⌥⇧E'] : ['Alt+Enter', 'Alt+Shift+E'];
    const fallbackCopy = isMac ? ['⌘⇧C'] : ['Ctrl+Shift+C'];
    const fallbackClose = ['Esc', isMac ? '⌥⇧W' : 'Alt+Shift+W'];

    if (!chrome.commands?.getAll) {
      setKeysElement(elKeyPromote, fallbackPromote);
      setKeysElement(elKeyCopy, fallbackCopy);
      setKeysElement(elKeyClose, fallbackClose);
      return;
    }

    chrome.commands.getAll((commands) => {
      const promoteCmd = commands.find((c) => c.name === 'promote-to-tab');
      const copyCmd = commands.find((c) => c.name === 'copy-url');
      const closeCmd = commands.find((c) => c.name === 'close-preview');

      const promoteKeys = [isMac ? '⌥⏎' : 'Alt+Enter'];
      if (promoteCmd && promoteCmd.shortcut) promoteKeys.push(promoteCmd.shortcut);

      const copyKeys = [isMac ? '⌘⇧C' : 'Ctrl+Shift+C'];
      if (copyCmd && copyCmd.shortcut && !copyKeys.includes(copyCmd.shortcut)) {
        copyKeys.push(copyCmd.shortcut);
      }

      const closeKeys = ['Esc'];
      if (closeCmd && closeCmd.shortcut) closeKeys.push(closeCmd.shortcut);

      setKeysElement(elKeyPromote, promoteKeys);
      setKeysElement(elKeyCopy, copyKeys);
      setKeysElement(elKeyClose, closeKeys);
    });
  }

  elEnabled.addEventListener('change', () => {
    save({ ...settings, enabled: elEnabled.checked });
  });

  for (const btn of modButtons) {
    btn.addEventListener('click', () => {
      const mod = btn.dataset.mod;
      const nextMods = {
        ...settings.modifiers,
        [mod]: !settings.modifiers[mod],
      };
      if (!hasAnyModifier(nextMods) && !settings.middleClick) return;
      save({ ...settings, modifiers: nextMods });
    });
  }

  elMiddleClick.addEventListener('change', () => {
    const nextMiddle = elMiddleClick.checked;
    const nextMods = { ...settings.modifiers };
    if (!nextMiddle && !hasAnyModifier(nextMods)) {
      nextMods.shift = true;
    }
    save({ ...settings, middleClick: nextMiddle, modifiers: nextMods });
  });

  for (const btn of sizeButtons) {
    btn.addEventListener('click', () => {
      save({ ...settings, sizePreset: btn.dataset.size });
    });
  }

  elClickBackdrop.addEventListener('change', () => {
    save({ ...settings, clickBackdropToClose: elClickBackdrop.checked });
  });

  elBlurBackdrop.addEventListener('change', () => {
    save({ ...settings, blurBackdrop: elBlurBackdrop.checked });
  });

  elEscapeToClose.addEventListener('change', () => {
    save({ ...settings, escapeToClose: elEscapeToClose.checked });
  });

  elPreserveCookies.addEventListener('change', () => {
    save({ ...settings, preserveCookies: elPreserveCookies.checked });
  });

  elOpenShortcuts.addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });

  chrome.storage.sync.get(STORAGE_KEYS.SETTINGS, (data) => {
    settings = normalizeSettings(data?.[STORAGE_KEYS.SETTINGS]);
    render();
  });

  loadShortcuts();
})();
