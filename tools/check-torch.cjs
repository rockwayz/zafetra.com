// Run with Node, Playwright and Chrome. An optional argument selects the HTML file.
// All requests are intercepted locally. No deployment or running server is required.
const { chromium } = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const index = process.argv[2] || path.join(root, 'index.html');
const field = '#field-canvas';

async function serve(page) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', message => {
    if (message.type() === 'error' && /zafetra: effects block failed/.test(message.text())) {
      errors.push(message.text());
    }
  });
  await page.route('**/*', route => {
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
  return errors;
}

function promotion(page) {
  return page.locator('.ghost-wrap, .ghost.core').evaluateAll(nodes =>
    nodes.map(node => getComputedStyle(node).willChange));
}

function litPixels(page) {
  return page.locator(field).evaluate(canvas => {
    const scaleX = canvas.width / canvas.clientWidth;
    const scaleY = canvas.height / canvas.clientHeight;
    const x = Number(canvas.dataset.spotX), y = Number(canvas.dataset.spotY);
    const l = Math.max(0, Math.floor((x - 128) * scaleX));
    const t = Math.max(0, Math.floor((y - 128) * scaleY));
    const r = Math.min(canvas.width, Math.ceil((x + 128) * scaleX));
    const b = Math.min(canvas.height, Math.ceil((y + 128) * scaleY));
    const pixels = canvas.getContext('2d').getImageData(l, t, r - l, b - t).data;
    let colorful = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const red = pixels[i], green = pixels[i + 1], blue = pixels[i + 2];
      if (pixels[i + 3] > 18 && Math.max(red, green, blue) - Math.min(red, green, blue) > 30) colorful++;
    }
    return colorful;
  });
}

async function desktop(browser) {
  const host = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = await serve(host);
  await host.addInitScript(() => {
    // Hold the idle bake until the spotlight is already over the field.
    window.requestIdleCallback = fn => {
      window.finishClone = () => {
        delete window.finishClone;
        fn();
      };
    };
    const requestFrame = window.requestAnimationFrame.bind(window);
    window.requestedFrames = 0;
    window.requestAnimationFrame = fn => {
      window.requestedFrames++;
      return requestFrame(fn);
    };
  });
  try {
    await host.goto('https://zafetra.test/fixture');
    const page = host.frame({ name: 'site' });
    const canvas = page.locator(field);
    assert.equal(await canvas.count(), 1);
    assert.equal(await page.evaluate(() => document.querySelectorAll('textPath').length), 0);
    assert.deepEqual(await promotion(page), ['auto', 'auto']);
    assert.equal(await canvas.getAttribute('data-lit-ready'), '0');

    // Start near a corner so the first colored frame must clip both source axes.
    await host.mouse.move(90, 90);
    await page.locator(field + '[data-spot-active="1"]').waitFor();
    await host.waitForTimeout(200);
    const ambient = await litPixels(page);
    await page.evaluate(() => window.finishClone());
    assert.equal(await canvas.getAttribute('data-lit-ready'), '1');
    const late = await litPixels(page);
    assert.ok(late > ambient + 40, `Late bake must paint colored pixels beside the pointer (${ambient} → ${late})`);

    // Make leave and re-entry land within one outstanding animation frame.
    await page.evaluate(() => new Promise(resolve => {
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
        if (now - start < 2000) requestAnimationFrame(sweep);
        else resolve();
      }
      requestAnimationFrame(sweep);
    }));
    assert.equal(await canvas.getAttribute('data-spot-active'), '1');
    assert.deepEqual(await promotion(page), ['auto', 'auto']);

    const blur = await page.evaluate(() => {
      document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
      const orb = document.querySelector('#orb');
      const pressed = orb.classList.contains('down');
      window.dispatchEvent(new Event('blur'));
      return [pressed, getComputedStyle(document.querySelector('main')).cursor,
              orb.classList.contains('down'), document.querySelector('#field-canvas').dataset.spotActive];
    });
    assert.deepEqual(blur, [true, 'auto', false, '0'], 'Blur must release both cursor and spotlight');

    // A real viewport crossing generates trusted pointerleave and pointerenter.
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
      if (gap) {
        await host.waitForTimeout(gap);
        const frames = await page.evaluate(() => window.requestedFrames);
        await host.waitForTimeout(60);
        assert.equal(await page.evaluate(() => window.requestedFrames), frames, 'A settled field must stop requesting frames');
      }
      const outside = await canvas.evaluate(canvas => [
        document.querySelector('#orb').style.opacity,
        canvas.dataset.spotActive,
        getComputedStyle(document.querySelector('main')).cursor
      ]);
      assert.deepEqual(outside, ['0', '0', 'auto']);
      assert.deepEqual(await promotion(page), ['auto', 'auto']);
      await canvas.evaluate(canvas => {
        window.addEventListener('pointermove', () => {
          const orb = document.querySelector('#orb');
          window.entry = [orb.style.opacity, orb.style.transform, canvas.dataset.spotActive,
                          canvas.dataset.spotX, canvas.dataset.spotY];
        }, { once: true });
      });
      await host.mouse.move(1200, 110);
      const [events, entry] = await page.evaluate(() => [window.boundaries.splice(0), window.entry]);
      assert.deepEqual(events, ['pointerleave', 'pointerenter']);
      assert.deepEqual(entry, ['1', 'translate(1180px, 90px)', '1', '1180.0', '90.0'],
                       'The light must return with the cursor on the first sample');
    }

    const motto = page.locator('.motto');
    const box = await motto.boundingBox();
    const y = box.y + box.height / 2;
    assert.equal(await motto.locator('canvas').count(), 0);
    await host.mouse.move(box.x + 2, y);
    await host.mouse.move(box.x + box.width - 4, y, { steps: 14 });
    await page.locator('.motto.illuminated canvas').waitFor({ timeout: 3000 });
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
    assert.equal(await canvas.getAttribute('data-spot-active'), '0');
    assert.equal(await canvas.getAttribute('data-lit-ready'), '0');
    assert.deepEqual(await promotion(page), ['auto', 'auto']);
    const reducedFrames = await page.evaluate(() => window.requestedFrames);
    await host.mouse.move(box.x + box.width / 2, y);
    assert.equal(await motto.evaluate(el => el.classList.contains('illuminated')), false);
    assert.equal(await canvas.getAttribute('data-spot-active'), '0');
    assert.equal(await page.evaluate(() => window.requestedFrames), reducedFrames);
    assert.equal(await canvas.evaluate(c =>
      c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v > 0)), true,
    'The static field must still render with reduced motion');

    await host.emulateMedia({ reducedMotion: 'no-preference' });
    await host.mouse.move(320, 185);
    await page.locator(field + '[data-spot-active="1"]').waitFor();
    await page.waitForFunction(() => typeof window.finishClone === 'function');
    await page.evaluate(() => window.finishClone());
    assert.equal(await canvas.getAttribute('data-lit-ready'), '1');

    await host.emulateMedia({ forcedColors: 'active' });
    await canvas.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !document.documentElement.classList.contains('has-orb'));
    assert.equal(await canvas.getAttribute('data-spot-active'), '0');
    await host.emulateMedia({ forcedColors: 'none', media: 'print' });
    await canvas.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  } finally {
    await host.close();
  }
}

async function touch(browser) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true
  });
  const errors = await serve(page);
  try {
    await page.goto('https://zafetra.test/');
    const canvas = page.locator(field);
    await page.locator(field + '[data-lit-ready="1"]').waitFor();
    assert.deepEqual(await canvas.evaluate(c => [c.width, c.height]), [780, 1688]);
    const input = await page.context().newCDPSession(page);
    await input.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: 15, y: 30 }]
    });
    assert.equal(await canvas.getAttribute('data-spot-active'), '1');
    assert.equal(await page.locator('#orb').evaluate(el => getComputedStyle(el).display), 'none');
    assert.equal(await page.locator('main').evaluate(el => getComputedStyle(el).cursor), 'auto');
    await input.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: 90, y: 60 }]
    });
    await page.waitForFunction(() => Number(document.querySelector('#field-canvas').dataset.spotX) > 55);
    assert.ok(await litPixels(page) > 40, 'Touch must paint colored pixels at the capped DPR');
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.equal(await canvas.getAttribute('data-spot-active'), '0');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    await desktop(browser);
    await touch(browser);
    console.log('OK: canvas light, viewport boundaries, motion gates, stardust and touch');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
