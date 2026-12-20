// Optional browser regression check. Build the production demo first.
// Run with Node, Playwright and a local Chrome installation.
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from 'playwright';

const count = Number(process.argv[2] ?? 8);
assert.ok(Number.isInteger(count) && count > 0, 'Expected a positive run count');

function watch() {
  const frames = [];
  window.result = { frames };
  new MutationObserver(records => {
    for (const { target, attributeName } of records) {
      if (target.id === 'canvas' && attributeName === 'data-live-renderer') {
        window.result.live = performance.now();
        window.result.backend = target.dataset.liveRenderer;
      }
      if (target.id !== 'first-frame' || frames.length >= 2 || attributeName !== 'data-frame') continue;
      const frame = {
        complete: performance.now(), ready: Number(target.dataset.renderedAt),
        start: Number(target.dataset.start), time: Number(target.dataset.time),
        width: target.width, height: target.height,
      };
      frames.push(frame);
      requestAnimationFrame(() => {
        frame.visible = target.isConnected && target.clientWidth > 0 && target.clientHeight > 0;
        setTimeout(() => { frame.afterAnimationFrame = performance.now(); }, 0);
      });
    }
  }).observe(document, { subtree: true, attributeFilter: ['data-frame', 'data-live-renderer'] });
}

async function run(url) {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 2300, height: 1309 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(watch);
    await page.goto(url + '?example=aurelia&renderer=hybrid');
    await page.waitForFunction(() => window.result.live, undefined, { polling: 50 });
    const { frames, live, backend, nodes } = await page.evaluate(() => ({
      ...window.result, nodes: window.four.scene.nodes.size,
    }));
    assert.deepEqual(errors, []);
    assert.equal(nodes, 2758);
    assert.equal(frames.length, 2, 'Expected two worker frames before GPU handover');
    const [a, b] = frames;
    for (const f of frames) {
      assert.deepEqual([f.width, f.height], [1920, 1280]);
      assert.ok(f.visible && f.start < f.ready && f.ready <= f.complete && f.complete <= f.afterAnimationFrame);
    }
    assert.ok(a.time < b.time && a.complete < b.complete && b.complete < live);
    return {
      backend, first: a.complete, secondCalculated: b.ready, second: b.complete,
      fromSceneStart: b.complete - a.start, afterAnimationFrame: b.afterAnimationFrame, live,
    };
  } finally { await browser.close(); }
}

const server = await preview({ preview: { host: '127.0.0.1', open: false } });
try {
  const runs = [];
  for (let i = 0; i < count; i++) runs.push(await run(server.resolvedUrls.local[0]));
  console.table(runs);
  for (const key of ['first', 'secondCalculated', 'second', 'fromSceneStart', 'afterAnimationFrame', 'live']) {
    const values = runs.map(row => row[key]).sort((a, b) => a - b);
    const mid = (count - 1) / 2;
    const median = (values[Math.floor(mid)] + values[Math.ceil(mid)]) / 2;
    console.log(key, median.toFixed(2), 'ms median,', values.filter(x => x < 250).length, 'of', count, 'under 250 ms');
  }
} finally { await server.close(); }
