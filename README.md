# ShiftView

Inspired by Arc’s Peek feature, ShiftView lets you preview links in Chrome without losing your place.

Shift+Click a link to preview it over a blurred backdrop in your current tab. Press Escape or click outside to dismiss it. Use the expand button to open the page next to your original tab and restore your scroll position where possible.

[Privacy policy](PRIVACY.md) · [Report an issue](https://github.com/IsItGreg/shiftview/issues) · [Store listing](store-assets/store-listing.md)

**Try it after installing.** Refresh this page and Shift+Click [Example Domain](https://example.com/). Press Esc to return here. No account is needed.

![ShiftView displaying a sample report over the original page](store-assets/screenshot-3-1280x800.png)

Thanks to the team at [The Browser Company](https://thebrowser.company/) for creating Peek in [Arc](https://arc.net/). ShiftView is an independent project.

## Using previews

- Use Shift+Click, customize the modifier keys, enable middle-click, or right-click a link and select **Open link in ShiftView**.
- Use Back, Forward and Reload inside the preview. Click the address or copy button to copy its URL.
- Pick Compact, Balanced or Large in the extension popup and adjust blur, dismissal and shortcuts.
- Ordinary previews use normal browser cookies and embedding restrictions. ShiftView unwraps supported Google and Slack links before opening them.

## Trusted previews

Select **Use sign-in** in the preview toolbar if a site shows you as signed out. If embedding fails, ShiftView offers the same choice directly. Use **Allow once** or **Always allow** only when you trust both sites. The latter remembers one specific HTTPS source and destination, including ports. A new deployment hostname requires a separate decision.

Open **Trusted sites** in the popup to add a destination for the current HTTPS page or remove a saved pair. Turning off **Enable trusted previews** pauses all saved pairs. Both revocation and disabling trusted previews close the affected previews.

For approved sites, an extension-owned frame loads the destination. Session rules are restricted to the source tab and the HTTPS hosts named in the approval. Only the extension-initiated frame load can have X-Frame-Options removed. Content Security Policy and cross-origin isolation headers remain intact. Cookie rules apply to eligible first-party resource requests for the destination, respecting cookie paths and browser stores. ShiftView does not add rules for requests outside a tab. Chrome cannot match a specific iframe ID in these rules, so other requests matching all conditions in the same tab can be affected.

When a deployment sends the preview to Vercel’s login page, ShiftView offers **Allow once** or **Always allow** for the original deployment. **Open in full tab** also opens that deployment. After approval, a temporary inactive tab can complete the normal sign-in flow, including on custom deployment domains. If embedding is still blocked, an approved preview can open in a separate Chrome window over the original page. Chrome controls its final size and position. Escape and the full-tab shortcut also work there.

Storybook previews stay in the tab when the component canvas loads. If the browser blocks that canvas inside an approved preview, ShiftView removes its temporary rules and opens the selected story in the same centered preview window. Press Escape to return to the original page.

Arkham web app previews on `arkham-*.vercel.arkm.com` use a separate API. The sign-in prompt names `api.arkm.com` when approval will also use your existing Arkham session for GET requests to that API. Approvals from older versions need renewal. Choose **Use sign-in** if the page loads without prompting. Address lookups stay inside the overlay, including when the session expires. For actions that need a signed-in write request, open a full tab.

## Install (Load Unpacked)

1. Open `chrome://extensions` (or `dia://extensions` in Dia).
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this `shiftview` folder.
4. Refresh any already-open tabs once so the content script attaches.

## Default Shortcuts

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Open link in ShiftView | `⇧ Shift + Click` (configurable) | `Shift + Click` (configurable) |
| Copy preview URL | `⌘⇧C` | `Ctrl + Shift + C` |
| Open preview in full tab | `⌥ Option + Enter` or `⌥⇧E` | `Alt + Enter` or `Alt + Shift + E` |
| Close preview | Click blurred backdrop, `Esc`, or `⌥⇧W` | Click blurred backdrop, `Esc`, or `Alt + Shift + W` |

You can customize the browser-level shortcuts at `chrome://extensions/shortcuts` (or via **Customize** in the ShiftView popup).

## Limitations

Browser settings, service workers, additional authentication domains and partitioned website storage can affect sign-in. Open a full tab to continue if needed. Promotion reloads the page and restores scrolling on a best-effort basis. Browser-internal pages and protected Chrome pages do not allow extension content scripts.

## Tests

Run `node --test test/*.test.mjs` with Node 20 or newer. The extension itself needs no build step.

The optional `node test/chrome-smoke.cjs` test needs OpenSSL, Playwright Core and a local Chrome for Testing executable. Set `CHROME_FOR_TESTING` to the executable path if it is outside Playwright's cache. Set `SHIFTVIEW_DIR` to an extracted ZIP to test the package. It uses loopback HTTPS fixtures, dummy cookies and a disposable profile.

## Packaging

Run `./package.sh` with Python 3.9 or newer to build `dist/shiftview-<version>.zip`. The upload contains the manifest at the archive root, the extension files, icons and license. The script checks icon dimensions and archive integrity, then prints a SHA-256 digest. The [store listing](store-assets/store-listing.md) has copy for each dashboard field and reviewer instructions.

To regenerate the store screenshots and promotional artwork, run `node store-assets/src/capture.cjs` with the browser test prerequisites above. The capture uses synthetic pages and a temporary profile. Set `SHIFTVIEW_DIR` to the extracted upload to capture that build. Set `STORE_OUTPUT` to write to a separate directory. The `--icon` option renders just the padded 128px icon from the source artwork.
