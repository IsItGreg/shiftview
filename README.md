# ShiftView

A lightweight Manifest V3 browser extension for Chrome, Dia, and Chromium browsers—built as a drop-in replacement for **Arc / Dia Peek** that actually preserves your sign-in state.

Hold `Shift` (or your custom hotkey) and click any link to open it in a centered modal right inside the current tab over a blurred backdrop. Click the blurred background or press `Esc` to dismiss, or click `⤢` to promote it into a full tab right next to the current one.

## Why ShiftView?

Built-in preview overlays like Dia's Peek often drop your signed-in session on cross-site links (especially Vercel deployments, protected previews, and authenticated apps).

ShiftView keeps you signed in inside the in-tab modal by installing **tab-scoped session `declarativeNetRequest` rules** only while a preview is open (and removing them immediately when you close it or leave the tab):

- **Framing bypass (active tab only):** Strips `X-Frame-Options` and `CSP` framing headers on `sub_frame` requests for the active tab so apps like Vercel, GitHub, and Linear can load inside the overlay.
- **Cross-site cookie preservation:** Reads your existing cookies for the target domain via `chrome.cookies` and attaches them to the preview frame's requests—including Service Worker requests (`TAB_ID_NONE`), so tools like Storybook's MSW (`mockServiceWorker.js`) authenticate cleanly too.
- **Vercel Deployment Protection SSO support:** Automatically completes the `preview → vercel.com/sso-api → preview` handshake in the background worker for fresh preview URLs that don't have `_vercel_jwt` yet, and stays live-synced via `chrome.cookies.onChanged`.
- **Redirect unwrapping:** Unwraps Gmail (`google.com/url?q=...`) and Slack (`slack-redir.net/link?url=...`) redirect wrappers so destination links load directly.

## Features

- **In-tab blurred modal:** Rounded floating panel over a dimmed + blurred backdrop—no separate OS window or tab clutter.
- **Instant dismiss:** Click the blurred background outside the panel or press `Esc` (double-`Esc` when focused in a text input) to return straight to your original page untouched.
- **Built-in preview toolbar:** Back, Forward, Reload, clickable `domain / Page Title` (click to copy URL), Copy URL, **Open in Full Tab (`⤢`)** with scroll-position handoff, and **Close (`×`)**.
- **Customizable trigger:** Defaults to `⇧ Shift + Click`, configurable to any modifier combo (`⌥ Opt`, `⌃ Ctrl`, `⌘ Cmd`, `⇧ Shift`) plus optional Middle Click, and a **Right-click → Open link in ShiftView** context menu item.

## Install (Load Unpacked)

1. Open `chrome://extensions` (or `dia://extensions` in Dia).
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this `shiftview` folder.
4. Refresh any already-open tabs once so the content script attaches.

## Default Shortcuts

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Open link in ShiftView | `⇧ Shift + Click` (configurable) | `Shift + Click` (configurable) |
| Open preview in full tab | `⌥ Option + Enter` or `⌥⇧E` | `Alt + Enter` or `Alt + Shift + E` |
| Close preview | Click blurred backdrop, `Esc`, or `⌥⇧W` | Click blurred backdrop, `Esc`, or `Alt + Shift + W` |

You can customize the browser-level shortcuts at `chrome://extensions/shortcuts` (or via **Customize** in the ShiftView popup).

## Limitations

- Sites that authenticate purely via `localStorage` / `IndexedDB` rather than cookies may still hit Chrome's cross-site storage partitioning inside iframes; click `⤢` anytime to open the current URL in a full tab.
- Promoting a preview to a full tab opens a real browser tab (preserving your scroll position), as Chromium extensions cannot detach an `<iframe>` into a top-level tab without reloading.

## Tests

No build step is required. Run the unit tests with:

```bash
node --test test/shared.test.mjs
```
