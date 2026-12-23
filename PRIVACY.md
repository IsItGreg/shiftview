# ShiftView privacy policy

Updated December 22, 2026 for version 0.2.4

ShiftView previews links you choose. The developer runs no collection server and receives no browsing data, cookies or page contents through the extension. ShiftView contains no analytics, ads, tracking pixels or remote extension scripts.

## When you open a preview

On HTTP and HTTPS pages, ShiftView checks clicks and shortcuts against your settings. It reads the selected link and may unwrap a Google or Slack redirect. The destination and its normal network providers receive the browser requests needed to load the page. Websites you open can set cookies, redirect, run scripts and process data under their own policies.

ShiftView uses the source and destination URLs, preview title, browser tab and frame identifiers, and scroll position for the toolbar, navigation, dismissal, and opening a preview in a full tab. It checks for the Storybook preview frame to detect a blocked component preview. The extension exchanges preview information using Chrome extension messaging. It copies a URL to your clipboard only when you request it. It does not read your clipboard.

## When you choose a trusted preview

Ordinary previews use the browser’s default cookie and embedding behavior. ShiftView installs no custom network rules for them. To use a signed-in preview, choose **Use sign-in** or respond to the prompt when a site cannot open. Only approve an HTTPS source and destination that you trust.

- **Allow once** applies to this preview. **Always allow** remembers the exact pair of HTTPS origins on this device, including any nonstandard ports. You can also add or remove pairs in **Trusted sites**. Turning off **Enable trusted previews** suspends saved approvals and closes active trusted previews.
- For a trusted preview, ShiftView accesses existing destination cookies, including authentication cookies, for the relevant browser cookie store. It uses an extension frame to load the destination. Temporary Chrome rules can remove the destination’s X-Frame-Options header for that load and attach eligible cookies to matching HTTPS resource requests in that tab. This can send a sign-in cookie in a context where Chrome would ordinarily withhold it. Rules match a tab and network conditions. Chrome cannot isolate these rules to one individual frame.
- Chrome reports cookie changes to the extension. ShiftView uses matching changes to refresh or clear temporary rules. It does not write cookie values into extension storage. The rules themselves can contain cookie values in memory.
- For an approved Vercel deployment, ShiftView can briefly open a background tab so the destination and Vercel can complete their normal sign-in flow. If embedding is still blocked, ShiftView can open a separate preview window with normal browser authentication. These navigations can appear in browser history and may update website cookies.
- For Arkham web app deployments on `arkham-*.vercel.arkm.com`, the approval also names `https://api.arkm.com`. ShiftView reads the API’s eligible secure, HTTP-only `arkham_session` cookie in the current browser store and uses it only for GET fetches and XMLHttpRequests to that API under this additional rule. The rule applies in the preview tab to requests initiated by the approved deployment hostname or its subdomains. The API receives its own session cookie. ShiftView does not forward deployment-only cookies to the API. Older approvals do not authorize this additional rule. A saved approval includes the API origin and can be removed in **Trusted sites**.
- ShiftView removes its preview rules on dismissal, replacement, opening a full tab, revocation, disabling trusted previews, or leaving or closing the source document. Switching to another tab leaves an open preview available when you return.

## Storage and control

- **Chrome sync storage** holds your preferences. Chrome may sync these across signed-in browsers according to your settings.
- **Local extension storage** holds remembered site pairs. Remove approvals individually in the popup or uninstall the extension to clear local extension storage.
- **Chrome session storage** holds temporary preview URLs, origin pairs, browser identifiers and sign-in mode while a preview is active. A full-tab handoff stores a temporary origin and scroll coordinates. A handoff is usable for 15 seconds and removed when consumed, when the corresponding tab closes or when the browser session ends. Session storage and network rules are cleared at the end of the browser session.

## Limited Use

ShiftView’s use and transfer of information received from Google APIs complies with the Chrome Web Store User Data Policy, including its [Limited Use requirements](https://developer.chrome.com/docs/webstore/program-policies/limited-use). ShiftView uses data solely to provide its preview features. The developer does not sell user data or use it for advertising, profiling or credit decisions.

## Contact

For privacy questions, email gsmelkov@gmail.com.
