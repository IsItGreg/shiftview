// Render the bundled extension on fictional, offline .test sites. No user profile.
const { chromium } = require('playwright-core');
const { strict: assert } = require('node:assert');
const { mkdtempSync, rmSync, mkdirSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve, join } = require('node:path');
const { pathToFileURL } = require('node:url');

const project = resolve(__dirname, '../..');
const extension = resolve(process.env.SHIFTVIEW_DIR || project);
const output = resolve(process.env.STORE_OUTPUT || join(project, process.argv.includes('--icon') ? 'icons' : 'store-assets'));
const profile = mkdtempSync(join(tmpdir(), 'shiftview-store-'));
const localPage = name => pathToFileURL(join(__dirname, name)).href;

async function capture() {
  const context = await chromium.launchPersistentContext(profile, {
    headless: true, executablePath: process.env.CHROME_FOR_TESTING,
    viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, colorScheme: 'light',
    args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  try {
    mkdirSync(output, { recursive: true });
    const [page] = context.pages();
    const write = (name, opts = {}) => page.screenshot({ path: join(output, name), ...opts });
    if (process.argv.includes('--icon')) {
      await page.setViewportSize({ width: 128, height: 128 });
      await page.goto(localPage('icon.html'));
      assert.equal(await page.locator('.tile img').evaluate(img => img.naturalWidth > 0), true);
      await write('icon128.png', { omitBackground: true });
      return;
    }
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const popup = await context.newPage();
    await popup.goto(worker.url().replace('background.js', 'popup.html'));
    await popup.locator('#trigger-preview').getByText(/Shift/).waitFor();
    await popup.locator('#key-copy kbd').first().waitFor();
    const popupImage = await popup.locator('body').screenshot({ animations: 'disabled' });
    await popup.close();
    let previewImage;
    await context.route('https://**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'brief.test' && url.pathname === '/settings.png') {
        return route.fulfill({ contentType: 'image/png', body: popupImage });
      }
      if (url.hostname === 'brief.test' && url.pathname === '/preview.png') {
        return route.fulfill({ contentType: 'image/png', body: previewImage });
      }
      const fixture = { 'brief.test': url.pathname === '/cover' ? 'screenshot1.html' : 'screenshot2.html',
        'stats.test': 'report.html' }[url.hostname];
      if (!fixture) return route.abort();
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: readFileSync(join(__dirname, fixture)) });
    });
    await page.goto('https://brief.test/');
    await page.bringToFront();
    await page.locator('img').evaluate(img => img.decode());
    await write('screenshot-2-1280x800.png');
    await page.getByRole('link', { name: /Open the report/ }).click({ modifiers: ['Shift'] });
    const report = page.frames().find(f => f.url().startsWith('https://stats.test/')) ||
      await page.waitForEvent('framenavigated', f => f.url().startsWith('https://stats.test/'));
    await report.getByRole('heading', { name: 'Weekly traffic' }).waitFor();
    await page.mouse.move(20, 20);
    await page.waitForTimeout(400); // Let the overlay transition finish.
    assert.equal(context.pages().length, 1);
    previewImage = await write('screenshot-3-1280x800.png');
    const client = await context.newCDPSession(page);
    const { nodes } = await client.send('Accessibility.getFullAXTree');
    const button = nodes.find(n => n.role.value === 'button' && n.name?.value === 'Use sign-in');
    const { model } = await client.send('DOM.getBoxModel', { backendNodeId: button.backendDOMNodeId });
    await page.mouse.click((model.content[0]+model.content[4])/2, (model.content[1]+model.content[5])/2);
    await page.mouse.move(20, 20);
    const prompt = await client.send('Accessibility.getFullAXTree');
    assert(prompt.nodes.some(n => n.name?.value === 'Allow once'));
    await write('screenshot-4-1280x800.png');
    await page.keyboard.press('Escape');
    await page.locator('#shiftview-extension-modal-host').waitFor({ state: 'detached' });
    await page.goto('https://brief.test/cover');
    await page.locator('img').evaluate(img => img.decode());
    await write('screenshot-1-1280x800.png');
    for (const [name, width, height] of [['promo-tile', 440, 280], ['marquee', 1400, 560]]) {
      await page.setViewportSize({ width, height });
      await page.goto(localPage(name + '.html'));
      await page.locator('img').evaluate(img => img.decode());
      await write(name + '-' + width + 'x' + height + '.png');
    }
  } finally {
    await context.close();
  }
}
capture().catch(err => { console.error(err); process.exitCode = 1; })
  .finally(() => rmSync(profile, { recursive: true, force: true }));
