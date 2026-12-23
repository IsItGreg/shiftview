# ShiftView · Chrome Web Store

Upload `dist/shiftview-0.2.4.zip` as the extension package. Add the listing images separately. The extension name and short description come from the manifest.

## Store listing

### Name

ShiftView

### Short description

Shift+Click links to preview them in your tab. Keep your place, open a full tab, and choose where to use signed-in previews.

### Detailed description

Inspired by Arc’s Peek feature, ShiftView lets you preview links in Chrome without losing your place.

Hold Shift and click a link to open a preview over the page you’re reading. Check a reference, skim an article, or inspect a deployment. Press Esc or click outside the preview to get back to the spot you left.

• Go back, go forward, reload, or copy the link from the preview toolbar.
• Open the preview in a full tab with Option+Enter on Mac or Alt+Enter on Windows and Linux. ShiftView tries to restore your scroll position.
• Choose from three preview sizes, turn background blur on or off, and customize your shortcut. You can also use middle-click or the right-click menu.

Signed-in previews are optional. Choose “Use sign-in” to allow a specific pair of sites once or remember your choice on this device. For approved previews, ShiftView can use the destination’s cookies and relax its frame restrictions. Only approve sites you trust. You can remove approvals at any time.

An approved Vercel preview may briefly open a background tab to complete sign-in. For supported Arkham deployments, the prompt names api.arkm.com when your session will also be used to read data from that API. Some sites block embedded previews and may open in a separate window.

ShiftView has no ads or analytics. No ShiftView account is required.

ShiftView is an independent project, unaffiliated with The Browser Company.

### Category

Workflow & Planning

### Language

English

### Homepage

https://github.com/IsItGreg/shiftview

### Support URL

https://github.com/IsItGreg/shiftview/issues

### Privacy policy URL

https://github.com/IsItGreg/shiftview/blob/main/PRIVACY.md

## Privacy practices

### Single purpose

Preview a link in the current tab so you can inspect its destination and return to the original page without losing your place.

### storage

Saves preview preferences in Chrome sync and remembered site approvals locally. Session storage tracks active previews and temporary scroll coordinates so a preview can open in a full tab at the same position. Cookie values are never saved in extension storage.

### contextMenus

Adds “Open link in ShiftView” to the link context menu so users can preview links without a keyboard shortcut.

### cookies

For approved previews, reads the destination’s eligible cookies from the current browser store to preserve sign-in. Cookie changes refresh or remove temporary rules. ShiftView checks for Vercel sign-in completion and, when an Arkham approval names api.arkm.com, uses the API’s own session cookie for GET requests to that host.

### webNavigation

Verifies the document and parent frame serving each preview, detects blocked nested frames and follows navigation so the toolbar reflects the current URL. Removes preview rules when the source document changes. ShiftView keeps no browsing history log.

### declarativeNetRequest

For approved HTTPS previews, temporary rules in the source tab can remove X-Frame-Options for the extension-initiated preview load and attach eligible cookies to matching destination requests. The additional Arkham rule, when approved, is limited to GET fetches and XMLHttpRequests to https://api.arkm.com from the deployment hostname and its subdomains. Rules end when the preview closes, approval is revoked, or the preview moves to a separate window.

### clipboardWrite

Copies the preview or active tab URL when the user clicks Copy or presses the copy shortcut. ShiftView never reads the clipboard.

### Host permissions

Links can appear on any HTTP or HTTPS page. The content script detects the user’s chosen gesture, displays the overlay, and handles navigation and dismissal in the preview. Access to HTTPS destinations also supports the optional signed-in preview flow for approved sites. ShiftView sends no browsing data to its developer.

### Remote code

No. All extension logic ships in the ZIP. A preview displays the website selected by the user in a separate browsing context. Website scripts run as part of that site and do not supply extension logic.

## Data use review

### Suggested disclosures

• Authentication information — sign-in cookies for approved previews.
• Web history — source and destination URLs, page titles, and remembered site pairs.
• User activity — link gestures, keyboard shortcuts, and scroll position.
• Website content — link targets, document titles, and embedded frame information.

### Publisher review

Check the dashboard definitions against the privacy policy before certifying. Data is used for previewing and navigating selected links. Normal website requests go to the sites the user opens. The developer receives no analytics or browsing data. Review the Limited Use statements yourself before submitting.

## Test instructions

### Reviewer instructions

No ShiftView account or test credentials are required.

1. Install the extension and open https://github.com/IsItGreg/shiftview in a new tab. Find “Try it after installing” near the top of the README.
2. Hold Shift and click “Example Domain”. Verify the preview opens over the README, then press Esc to dismiss it.
3. Open the preview again. Click “Use sign-in” to inspect the site pair and choose “Back to preview”. The full-tab button opens the destination in a regular tab.
4. In the extension popup, choose Compact. Right-click “Example Domain” and choose “Open link in ShiftView” to test the new size.
5. To test optional trust, select “Use sign-in” and “Allow once” for this example. Close the preview and check that no new entry appears under Trusted sites. The public example does not require signing in.

## Distribution

### Proposed settings

Public · Free · All regions · English

## Graphic assets

| Field | File |
| --- | --- |
| Store icon | `../icons/icon128.png` |
| 1 · Overview | `screenshot-1-1280x800.png` |
| 2 · Settings | `screenshot-2-1280x800.png` |
| 3 · In-tab preview | `screenshot-3-1280x800.png` |
| 4 · Sign-in choices | `screenshot-4-1280x800.png` |
| Small promo tile | `promo-tile-440x280.png` |
| Marquee | `marquee-1400x560.png` |

The first two images pair a captured preview and extension popup with explanatory text. The other two show the full preview and approval screen on fictional test sites.

## References

- [Store listing fields](https://developer.chrome.com/docs/webstore/cws-dashboard-listing)
- [Privacy practices](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)
- [User data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)
- [Review and publication](https://developer.chrome.com/docs/webstore/publish)
