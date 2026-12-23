// Optional browser regression test. Uses only loopback pages and a temporary profile.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve, join } = require('node:path');
const { createServer } = require('node:https');
const { once } = require('node:events');

async function run() {
  const path = resolve(process.env.SHIFTVIEW_DIR || join(__dirname, '..'));
  const dir = mkdtempSync(join(tmpdir(), 'shiftview-test-'));
  let context, server;
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-days', '1', '-keyout', 'key', '-out', 'cert', '-subj', '/CN=start.test'],
      { cwd: dir, stdio: 'ignore' });
    let target, login;
    const lookupSite = 'https://arkham-git-shiftview-test.vercel.arkm.com';
    const lookupApi = 'https://api.arkm.com';
    const apiRequests = [];
    server = createServer({
      key: readFileSync(join(dir, 'key')), cert: readFileSync(join(dir, 'cert')),
    }, (req, res) => {
      const signed = req.headers.cookie?.split('; ').includes('demo=yes') || false;
      if (req.headers.host === 'api.arkm.com') {
        if (req.url === '/set-session') {
          res.setHeader('Set-Cookie', [
            'arkham_session=demo; Domain=arkm.com; HttpOnly; Secure; SameSite=Lax; Path=/',
            'unrelated=other; HttpOnly; Secure; SameSite=Lax; Path=/',
          ]);
          return res.end('Fixture session');
        }
        res.setHeader('Access-Control-Allow-Origin', lookupSite);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', 'x-demo');
        if (req.method === 'OPTIONS') return res.end();
        const session = req.headers.cookie?.split('; ').includes('arkham_session=demo') || false;
        apiRequests.push({ method: req.method, session, onlySession: req.headers.cookie === 'arkham_session=demo' });
        res.writeHead(session ? 200 : 401);
        return res.end(session ? 'Transfer rows loaded' : 'Sign in to look up addresses.');
      }
      if (req.url === '/set') res.setHeader('Set-Cookie', 'demo=yes; HttpOnly; Secure; SameSite=Lax; Path=/');
      if (req.url === '/protected') res.setHeader('X-Frame-Options', 'DENY');
      if (req.url === '/strict') res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      if (req.url === '/api') return res.end(signed ? 'signed in' : 'guest');
      if (req.url === '/deployment' && !signed) {
        res.setHeader('Content-Type', 'text/html');
        return res.end('<script>location.replace("https://vercel.com/login?next=preview")</script>');
      }
      res.setHeader('Content-Type', 'text/html');
      // The manager loads inside the approved preview. Its own iframe is a
      // separate navigation and can be redirected to a non-embeddable login.
      if (req.url === '/login') {
        res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
        return res.end('<title>Login</title>');
      }
      // A real credentialed request to a separate same-site API. The response
      // depends on the session cookie, never on whether this is a frame.
      if (req.url.startsWith('/lookup')) {
        return res.end(`<title>Account</title><button>Settings</button><main></main>
          <script>
            const panel = document.querySelector('main');
            const refused = '<div role="alert"><p>Sign in to look up addresses.</p><button>Retry</button></div>';
            if (location.pathname === '/lookup-ok') {
              // A transient refusal can resolve in place. Hidden or unrelated
              // alerts left over after that must not open a window either.
              panel.innerHTML = refused;
              setTimeout(() => {
                panel.innerHTML = '<div hidden>' + refused + '</div>' + refused.replace('Sign in to look up addresses.', 'Temporary error');
              }, 120);
            } else {
              history.replaceState(null, '', '/lookup?view=transfers#holdings');
              fetch('${lookupApi}/balances/entity/binance', { credentials: 'include', headers: { 'x-demo': 'lookup' } })
                .then(async response => { panel.innerHTML = response.ok ? await response.text() : refused; });
            }
          </script>`);
      }
      if (req.url.startsWith('/iframe.html?')) {
        if (!signed && !req.url.includes('id=public')) {
          res.writeHead(302, { Location: login });
          return res.end();
        }
        return res.end('<button>Canvas ready</button>');
      }
      if (req.url.startsWith('/storybook?')) {
        const story = req.url === '/storybook?id=public' ? 'public' : 'private';
        // An unrelated blocked frame must not dislodge a working canvas.
        const unrelated = story === 'public' ? '<iframe src="' + login + '"></iframe>' : '';
        return res.end('<title>Storybook</title><h1>Storybook</h1>' +
          unrelated +
          '<iframe id="storybook-preview-iframe" src="/iframe.html?viewMode=story&id=' + story + '"></iframe>');
      }
      res.end('<title>Example</title><body style="height:2400px">' +
        '<a href="' + target + '/plain">Ordinary</a> ' +
        '<a href="' + lookupSite + '/lookup">Lookup</a> ' +
        '<a href="' + target + '/lookup-ok">Other error</a> ' +
        '<a href="' + target + '/deployment">Deployment</a> ' +
        '<a href="https://vercel.com/login">Direct login</a> ' +
        '<a href="' + target + '/protected">Protected</a> ' +
        '<a href="' + target + '/storybook?id=public">Public story</a> ' +
        '<a href="' + target + '/storybook?id=private">Private story</a> ' +
        '<a href="' + target + '/strict">Strict</a>' +
        '<h1>' + (signed ? 'Signed in' : 'Guest') + '</h1><p></p>' +
        '<script>fetch("/api").then(r=>r.text()).then(t=>document.querySelector("p").textContent=t)</script></body>');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    target = 'https://shiftview-test.vercel.arkm.com:' + port;
    login = 'https://login.test:' + port + '/login';
    context = await chromium.launchPersistentContext(join(dir, 'profile'), {
      executablePath: process.env.CHROME_FOR_TESTING || chromium.executablePath(),
      headless: true, ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 },
      args: ['--no-proxy-server', '--host-resolver-rules=MAP ' + new URL(lookupSite).hostname + ' 127.0.0.1:' + port +
        ', MAP api.arkm.com 127.0.0.1:' + port + ', MAP shiftview-test.vercel.arkm.com 127.0.0.1, MAP *.test 127.0.0.1, MAP * ~NOTFOUND',
        '--disable-extensions-except=' + path, '--load-extension=' + path],
    });
    const page = context.pages()[0];
    // Stub only the redirect landing page. All other non-test hosts fail DNS.
    await context.route('https://vercel.com/login*', route => route.fulfill({
      contentType: 'text/html', body: '<title>Login</title><h1>Login destination</h1>',
    }));
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 6000 });
    const extension = worker.url().split('/background.js')[0];
    const state = () => worker.evaluate(async () => ({
      rules: (await chrome.declarativeNetRequest.getSessionRules()).map(rule => rule.condition),
      active: Object.keys(await chrome.storage.session.get(null)).filter(key => key.startsWith('preview:')),
    }));
    async function until(check, description) {
      for (let i = 0; i < 100; i++) {
        if (await check()) return;
        await page.waitForTimeout(60);
      }
      assert.fail('Timed out waiting for ' + description);
    }
    const preview = () => page.frames().find(frame => frame.url().startsWith(target));
    const peek = name => page.getByRole('link', { name, exact: true }).click({ modifiers: ['Shift'] });
    const clean = () => until(async () => {
      const { rules, active } = await state();
      return !rules.length && !active.length && !(await page.locator('#shiftview-extension-modal-host').count());
    }, 'preview cleanup');

    // The toolbar is in a closed shadow root. Use a real mouse click at its
    // accessible button's layout bounds, so changes to wrapping won't matter.
    const client = await context.newCDPSession(page);
    async function clickButton(label) {
      let box;
      await until(async () => {
        const { nodes } = await client.send('Accessibility.getFullAXTree');
        const button = nodes.find(n => n.role.value === 'button' && n.name?.value === label);
        if (button) {
          const result = await client.send('DOM.getBoxModel', { backendNodeId: button.backendDOMNodeId });
          box = result.model.content;
        }
        return !!box;
      }, label);
      await page.mouse.click((box[0] + box[4]) / 2, (box[1] + box[5]) / 2);
    }
    const signedIn = async () => {
      await until(async () => preview() && (await state()).rules.length === 2, 'authenticated preview');
      await preview().getByRole('heading', { name: 'Signed in' }).waitFor({ timeout: 3000 });
      await preview().locator('p').getByText('signed in').waitFor({ timeout: 3000 });
      assert.ok((await state()).rules.every(rule => rule.tabIds.length === 1 && rule.tabIds[0] > 0));
    };

    await page.goto(lookupApi + '/set-session');
    await page.goto(lookupSite + '/lookup');
    await page.getByText('Transfer rows loaded').waitFor({ timeout: 4000 });
    await page.goto(target + '/set');
    await page.goto('https://start.test:' + port);
    const lookup = () => page.frames().find(frame => frame.url().startsWith(lookupSite + '/lookup'));
    await peek('Lookup');
    await until(() => lookup(), 'initial lookup');
    await lookup().getByRole('button', { name: 'Retry' }).waitFor({ timeout: 3000 });
    assert.equal(apiRequests.at(-1).session, false);
    assert.equal((await state()).rules.length, 0);
    assert.equal(context.pages().length, 1);
    await clickButton('Use sign-in');
    await clickButton('Allow once');
    await until(() => context.pages().length > 1 || lookup()?.getByText('Transfer rows loaded').isVisible().catch(() => false),
      'signed-in lookup in the original overlay');
    assert.equal(context.pages().length, 1, 'lookup must stay in the overlay');
    assert.equal(lookup().url(), lookupSite + '/lookup?view=transfers#holdings');
    assert.equal(apiRequests.at(-1).onlySession, true);
    const apiCall = async (frame, method) => frame.evaluate(async ({ url, method }) => {
      const response = await fetch(url, { method, credentials: 'include' });
      return response.status;
    }, { url: lookupApi + '/balances/entity/binance', method });
    assert.equal(await apiCall(lookup(), 'POST'), 401);
    assert.equal(await apiCall(lookup(), 'GET'), 200);
    assert.equal(apiRequests.at(-1).onlySession, true);
    // The same deployment embedded in a second tab must still be signed out.
    const other = await context.newPage();
    await other.goto('https://start.test:' + port);
    await other.getByRole('link', { name: 'Lookup', exact: true }).click({ modifiers: ['Shift'] });
    await until(() => other.frames().find(frame => frame.url().startsWith(lookupSite + '/lookup')),
      'unapproved lookup in a second tab');
    const otherFrame = other.frames().find(frame => frame.url().startsWith(lookupSite + '/lookup'));
    await otherFrame.getByRole('button', { name: 'Retry' }).waitFor({ timeout: 3000 });
    assert.equal(await apiCall(otherFrame, 'GET'), 401);
    await other.close();
    await page.bringToFront();
    assert.equal(await apiCall(lookup(), 'GET'), 200);
    const apiRule = async () => (await state()).rules.some(r => new RegExp(r.regexFilter).test(lookupApi + '/user'));
    assert.ok(await apiRule());
    await context.clearCookies({ name: 'arkham_session' });
    await until(async () => !(await apiRule()), 'sign-out cleanup');
    assert.equal(await apiCall(lookup(), 'GET'), 401);
    await clickButton('Reload');
    await until(() => lookup()?.getByRole('button', { name: 'Retry' }).isVisible().catch(() => false),
      'signed-out inline error');
    await page.waitForTimeout(650);
    assert.equal(context.pages().length, 1, 'a genuinely signed-out session must not trigger a window');
    await lookup().getByRole('button', { name: 'Settings' }).click();
    await page.keyboard.press('Escape');
    await clean();

    await peek('Direct login');
    await until(() => page.frames().some(f => f.url() === 'https://vercel.com/login'), 'direct login link');
    await clickButton('Use sign-in');
    await clickButton('Back to preview');
    await page.keyboard.press('Escape');
    await clean();

    await peek('Deployment');
    await until(async () => {
      const { nodes } = await client.send('Accessibility.getFullAXTree');
      return nodes.some(n => n.name?.value === 'Use your Vercel sign-in?') &&
        nodes.some(n => n.role.value === 'button' && n.name?.value === 'Allow once');
    }, 'deployment sign-in prompt');
    assert.equal((await state()).rules.length, 0);
    await clickButton('Allow once');
    await signedIn();
    assert.equal(preview().url(), target + '/deployment');
    await page.keyboard.press('Escape');
    await clean();
    await peek('Deployment');
    await clickButton('Open in full tab ↗');
    await clean();
    const deployment = context.pages().find(p => p !== page);
    await deployment.getByRole('heading', { name: 'Signed in' }).waitFor({ timeout: 4000 });
    assert.equal(deployment.url(), target + '/deployment');
    await deployment.close();
    await page.bringToFront();

    await peek('Private story');
    await until(() => preview()?.evaluate(() => document.readyState === 'complete' &&
      document.querySelector('#storybook-preview-iframe')?.contentDocument === null), 'unapproved blocked canvas');
    assert.equal(context.pages().length, 1);
    assert.equal((await state()).rules.length, 0);
    const canvas = frame => frame.frameLocator('#storybook-preview-iframe').getByRole('button', { name: 'Canvas ready' });
    await clickButton('Use sign-in');
    await clickButton('Allow once');
    await until(() => context.pages().length === 2, 'one-time Storybook window');
    const onceWindow = context.pages().find(p => p !== page);
    await canvas(onceWindow).click({ timeout: 4000 });
    assert.equal((await state()).rules.length, 0);
    await onceWindow.keyboard.press('Alt+Enter');
    await clean();
    assert.ok(onceWindow.isClosed());
    const fullStory = context.pages().find(p => p !== page);
    await canvas(fullStory).waitFor({ timeout: 4000 });
    assert.equal(fullStory.url(), target + '/storybook?id=private');
    await fullStory.close();
    await page.bringToFront();

    await peek('Ordinary');
    await until(() => preview()?.url().endsWith('/plain'), 'ordinary preview');
    await preview().getByRole('heading', { name: 'Guest' }).waitFor();
    assert.equal((await state()).rules.length, 0);
    await page.keyboard.press('Escape');
    await clean();

    await peek('Protected');
    await clickButton('Allow once');
    await signedIn();
    const before = preview().waitForNavigation({ timeout: 4000 });
    await clickButton('Reload');
    await before;
    await signedIn();
    await page.mouse.click(20, 250);
    await clean();

    await peek('Deployment');
    await clickButton('Always allow');
    await signedIn();
    await page.reload();
    await clean();
    await peek('Other error');
    await until(() => preview()?.url().endsWith('/lookup-ok'), 'other error');
    await preview().getByText('Temporary error').waitFor({ timeout: 3000 });
    await page.waitForTimeout(800);
    assert.equal(context.pages().length, 1);
    assert.equal((await state()).rules.length, 2);
    await page.keyboard.press('Escape');
    await clean();
    await peek('Deployment');
    await signedIn();
    assert.equal(preview().url(), target + '/deployment');
    await page.keyboard.press('Escape');
    await clean();
    await peek('Ordinary');
    await signedIn();
    await preview().getByRole('link', { name: 'Protected' }).click();
    await until(() => preview()?.url().endsWith('/protected'), 'in-site navigation');
    await signedIn();
    await clickButton('Back');
    await until(() => preview()?.url().endsWith('/plain'), 'back');
    await signedIn();
    await clickButton('Forward');
    await until(() => preview()?.url().endsWith('/protected'), 'forward');
    await signedIn();
    await preview().evaluate(() => scrollTo(0, 510));
    await page.waitForTimeout(220);
    await page.keyboard.press('Alt+Enter');
    await clean();
    const promoted = context.pages().find(p => p !== page);
    await until(async () => (await promoted.evaluate(() => scrollY)) === 510, 'scroll handoff');
    await promoted.close();
    await page.bringToFront();

    await peek('Public story');
    await until(() => preview()?.url().endsWith('/storybook?id=public'), 'public Storybook');
    await canvas(preview()).click({ timeout: 4000 });
    assert.equal(context.pages().length, 1);
    await page.keyboard.press('Escape');
    await clean();
    await peek('Private story');
    await until(() => context.pages().length === 2, 'blocked Storybook canvas fallback');
    const story = context.pages().find(p => p !== page);
    await canvas(story).click({ timeout: 4000 });
    assert.equal(story.url(), target + '/storybook?id=private');
    assert.equal((await state()).rules.length, 0);
    await story.keyboard.press('Escape');
    await clean();
    assert.ok(story.isClosed());
    await page.bringToFront();

    await peek('Strict');
    await until(() => context.pages().length === 2, 'fallback window');
    const win = context.pages().find(p => p !== page);
    await win.getByRole('heading', { name: 'Signed in' }).waitFor({ timeout: 4000 });
    assert.equal((await state()).rules.length, 0);
    await win.keyboard.press('Escape');
    await clean();
    assert.ok(win.isClosed());
    await page.bringToFront();

    await peek('Protected');
    await signedIn();
    const popup = await context.newPage();
    await popup.goto(extension + '/popup.html');
    await popup.locator('summary').click();
    await popup.getByRole('button', { name: /Remove/ }).click();
    await clean();
    await popup.close();
    await page.bringToFront();
    await peek('Ordinary');
    await clickButton('Use sign-in');
    await clickButton('Allow once');
    await signedIn();
    await worker.evaluate(() => chrome.storage.sync.set({ shiftViewSettings: { preserveCookies: false } }));
    await clean();
    console.log('Passed inline lookup, tab isolation, sign-out, Vercel redirect, trust, navigation, promotion, Storybook, fallback, revocation and cleanup checks.');
  } finally {
    await context?.close();
    server?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
