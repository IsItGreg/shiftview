// The embedding page never supplies the destination. Only the service worker
// can authorize this document, once, for a pending preview in this tab.
(async () => {
  if (window === window.top || window.parent !== window.top) return;
  const token = location.hash.slice(1);
  const result = await chrome.runtime.sendMessage({ action: 'HOST_READY', token });
  if (!result?.ok) return;

  // Keep redirects inside the approved HTTPS origin. The user can always
  // continue a cross-site sign-in in a real tab.
  const origin = new URL(result.url).origin;
  const policy = document.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = 'frame-src ' + origin;
  document.head.append(policy);

  const frame = document.createElement('iframe');
  frame.referrerPolicy = 'no-referrer';
  frame.title = 'Signed-in preview';
  frame.name = result.name;
  frame.addEventListener('load', () => {
    chrome.runtime.sendMessage({ action: 'HOST_LOADED' }).catch(() => {});
  });
  // Keep approved reloads and ordinary in-site links scoped to this wrapper.
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab || message.action !== 'HOST_NAVIGATE' ||
        message.recipient !== result.name || new URL(message.url).origin !== origin) return;
    if (message.recreate) frame.remove();
    frame.src = message.url;
    if (message.recreate) document.body.append(frame);
    respond({ ok: true });
  });
  frame.src = result.url;
  document.body.append(frame);
})().catch(() => {});
