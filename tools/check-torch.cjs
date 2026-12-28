// Run with Node, Playwright and Chrome. Optional argument selects a baseline HTML file.
// All requests are intercepted locally. No deployment or running server is required.
const { chromium } = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');

async function check(browser) {
  const root = path.resolve(__dirname, '..');
  const index = process.argv[2] || path.join(root, 'index.html');
  const host = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  host.on('pageerror', e => errors.push(e.message));
  await host.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://zafetra.test') return route.abort();
    if (url.pathname === '/fixture') return route.fulfill({
      contentType: 'text/html',
      body: '<style>body{margin:0}iframe{border:none;margin:20px}</style>' +
            '<iframe name="site" src="/" width="1240" height="760"></iframe>'
    });
    if (url.pathname === '/') return route.fulfill({ path: index });
    if (!/^\/(assets\/asset-\d+\.woff2|favicon\.ico)$/.test(url.pathname)) return route.abort();
    return route.fulfill({ path: path.join(root, url.pathname) });
  });
  await host.addInitScript(() => {
    // Force the rare order in which the pointer reaches the page before the clone.
    window.requestIdleCallback = fn => { window.finishClone = fn; };
  });
  await host.goto('https://zafetra.test/fixture');
  const page = host.frame({ name: 'site' });
  await host.mouse.move(90, 90);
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
  // Cross a real viewport boundary. Unlike blur, crossing the frame
  // generates trusted browser pointer events, including pointerover.
  await host.mouse.move(100, 110);
  await page.evaluate(() => {
    window.boundaries = [];
    for (const type of ['pointerleave', 'pointerenter']) {
      document.documentElement.addEventListener(type, event => {
        if (event.isTrusted) window.boundaries.push(type);
      });
    }
  });
  for (const gap of [0, 2100]) {
    await host.mouse.move(24, 110);
    await host.mouse.move(5, 110);
    await host.mouse.move(5, 5);
    await host.mouse.move(1200, 5);
    // Stay outside past the previous 1.5 s release point on the second run.
    if (gap) await host.waitForTimeout(gap);
    const outside = await page.evaluate(() => [
      document.querySelector('#orb').style.opacity,
      document.querySelector('#torch').style.opacity,
      getComputedStyle(document.querySelector('main')).cursor,
      ...Array.from(document.querySelectorAll('.ghost-wrap'), el => el.style.willChange)
    ]);
    await page.evaluate(() => {
      window.addEventListener('pointermove', () => {
        const transform = id => document.querySelector(id).style.transform;
        window.entry = ['#orb', '#torch', '#feather'].map(transform);
      }, { once: true });
    });
    await host.mouse.move(1200, 110);
    const result = await page.evaluate(() => [window.boundaries.splice(0), window.entry]);
    assert.deepEqual(result[0], ['pointerleave', 'pointerenter']);
    assert.deepEqual(outside, ['0', '0', 'auto', 'transform', 'transform']);
    assert.deepEqual(result[1], Array(3).fill('translate(1180px, 90px)'),
                     'The light must return with the cursor on the first sample');
  }
  // The motto is the only spark emitter. Exercise the real hit target and
  // confirm that the transparent surface cannot intercept text selection.
  const motto = page.locator('.motto');
  const box = await motto.boundingBox();
  const y = box.y + box.height / 2;
  assert.equal(await motto.locator('canvas').count(), 0);
  await host.mouse.move(box.x + 2, y);
  await host.mouse.move(box.x + box.width - 4, y, { steps: 14 });
  await page.waitForFunction(() => document.querySelector('.motto.illuminated canvas'),
                             null, { timeout: 3000 });
  assert.deepEqual(await motto.boundingBox(), box);
  const dustVisible = () => motto.locator('canvas').evaluate(c =>
    c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v > 0));
  assert.equal(await dustVisible(), true);
  assert.equal(await motto.locator('canvas').evaluate(c => getComputedStyle(c).pointerEvents), 'none');
  await host.mouse.move(60, 70);
  await host.waitForTimeout(1650);
  assert.equal(await dustVisible(), false);
  assert.equal(await motto.evaluate(el => el.classList.contains('illuminated')), false);
  await host.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => !document.documentElement.classList.contains('has-orb'));
  assert.equal(await page.locator('main').evaluate(el => getComputedStyle(el).cursor), 'auto');
  assert.equal(await page.locator('.ghost-wrap').first().evaluate(el => el.style.willChange), '');
  await host.mouse.move(box.x + box.width / 2, y);
  assert.equal(await motto.evaluate(el => el.classList.contains('illuminated')), false);
  await host.emulateMedia({ reducedMotion: 'no-preference' });
  await host.mouse.move(320, 185);
  await page.waitForFunction(() => document.querySelector('#reveal').style.opacity === '1',
                             null, { timeout: 4500 });
  assert.deepEqual(errors, []);
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  try { await check(browser); } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
