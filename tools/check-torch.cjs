// Run with Node, Playwright and Chrome. Optional argument selects a baseline HTML file.
// All requests are intercepted locally. No deployment or running server is required.
const { chromium } = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');

async function check(browser) {
  const root = path.resolve(__dirname, '..');
  const index = process.argv[2] || path.join(root, 'index.html');
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://zafetra.test') return route.abort();
    if (url.pathname === '/') return route.fulfill({ path: index });
    if (!/^\/(assets\/asset-\d+\.woff2|favicon\.ico)$/.test(url.pathname)) return route.abort();
    return route.fulfill({ path: path.join(root, url.pathname) });
  });
  await page.addInitScript(() => {
    // Force the rare order in which the pointer reaches the page before the clone.
    window.requestIdleCallback = fn => { window.finishClone = fn; };
  });
  await page.goto('https://zafetra.test/');
  await page.mouse.move(90, 90);
  await page.waitForFunction(() => document.querySelector('#torch').style.opacity === '1');
  const late = await page.evaluate(() => {
    window.finishClone();
    return ['#reveal', '#feather'].map(s => document.querySelector(s).style.opacity);
  });
  // Make leave and re-entry land within one outstanding animation frame.
  await page.evaluate(() => {
    const root = document.documentElement;
    const main = document.querySelector('main');
    const move = x => main.dispatchEvent(new PointerEvent('pointermove', {
      pointerType: 'mouse', clientX: x, clientY: 80, bubbles: true
    }));
    move(850);
    root.dispatchEvent(new PointerEvent('pointerleave'));
    move(110);
    const start = performance.now();
    function sweep(now) {
      move(630 + 480 * Math.sin(now / 110));
      if (now - start < 2000) return requestAnimationFrame(sweep);
      window.afterSweep = [...document.querySelectorAll('.ghost-wrap, main > .ghost-wrap .core')]
        .map(el => el.style.willChange);
    }
    requestAnimationFrame(sweep);
  });
  await page.waitForFunction(() => window.afterSweep);
  const active = await page.evaluate(() => window.afterSweep);
  const blur = await page.evaluate(() => {
    document.dispatchEvent(new PointerEvent('pointerdown'));
    window.dispatchEvent(new Event('blur'));
    return [getComputedStyle(document.querySelector('main')).cursor,
            document.querySelector('#orb').classList.contains('down')];
  });
  console.log({ late, active, blur, errors });
  assert.deepEqual(late, ['1', '1'], 'Late color layer must follow the active torch');
  assert.deepEqual(active, ['transform', 'transform', 'transform'], 'Leave timer fired during a sweep');
  assert.deepEqual(blur, ['auto', false], 'Native cursor or pressed state lost on blur');
  await page.waitForFunction(() => !document.querySelector('.ghost-wrap').style.willChange,
                             null, { timeout: 4500 });
  await page.mouse.move(275, 155);
  await page.waitForFunction(() => document.querySelector('#orb').style.opacity === '1');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => !document.documentElement.classList.contains('has-orb'));
  assert.equal(await page.locator('main').evaluate(el => getComputedStyle(el).cursor), 'auto');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.mouse.move(320, 185);
  await page.waitForFunction(() => document.querySelector('#reveal').style.opacity === '1',
                             null, { timeout: 4500 });
  assert.deepEqual(errors, []);
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  try { await check(browser); } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
