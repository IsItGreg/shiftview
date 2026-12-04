(function () {
  'use strict';

  const {
    STORAGE_KEYS,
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
  const elKeyClose = document.getElementById('key-close');
  const modButtons = Array.from(document.querySelectorAll('.mod-btn'));
  const sizeButtons = Array.from(document.querySelectorAll('.seg-btn'));

  let settings = normalizeSettings(null);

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
    const fallbackClose = ['Esc', isMac ? '⌥⇧W' : 'Alt+Shift+W'];

    if (!chrome.commands?.getAll) {
      setKeysElement(elKeyPromote, fallbackPromote);
      setKeysElement(elKeyClose, fallbackClose);
      return;
    }

    chrome.commands.getAll((commands) => {
      const promoteCmd = commands.find((c) => c.name === 'promote-to-tab');
      const closeCmd = commands.find((c) => c.name === 'close-preview');

      const promoteKeys = [isMac ? '⌥⏎' : 'Alt+Enter'];
      if (promoteCmd && promoteCmd.shortcut) promoteKeys.push(promoteCmd.shortcut);

      const closeKeys = ['Esc'];
      if (closeCmd && closeCmd.shortcut) closeKeys.push(closeCmd.shortcut);

      setKeysElement(elKeyPromote, promoteKeys);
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
