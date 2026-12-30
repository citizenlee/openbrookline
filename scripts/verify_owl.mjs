// Run after the production build. Captures are local review artifacts.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { PNG } from 'pngjs';
if (fs.existsSync('node_modules/playwright-core/.local-browsers')) process.env.PLAYWRIGHT_BROWSERS_PATH ??= '0';
const { chromium } = await import('playwright');
const out = 'screenshots/owl';
fs.mkdirSync(out, { recursive: true });
const server = await preview({ configFile: false, preview: { port: 4181, host: '127.0.0.1', strictPort: true } });
const url = 'http://127.0.0.1:4181/';
const errors = [];
let browser;
async function load(failure, phone = false) {
  const page = await browser.newPage({
    viewport: phone ? { width: 390, height: 844 } : { width: 1600, height: 1000 },
    hasTouch: phone,
    deviceScaleFactor: 1,
  });
  page.on('console', (m) => {
    if (failure === 'missing' && m.location().url.endsWith('/data/news.json') && /404/.test(m.text())) return;
    if (m.type() === 'error' || (m.type() === 'warning' && /WebGL|THREE/i.test(m.text()))) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  if (failure)
    await page.route('**/data/news.json', (r) =>
      r.fulfill({
        status: failure === 'missing' ? 404 : 200,
        contentType: 'application/json',
        body: failure === 'empty' ? JSON.stringify({ schema: 1, updated: new Date().toISOString(), items: [] }) : '{',
      }),
    );
  await page.goto(url);
  await page.waitForFunction(() => window.ob?.ready === true && window.ob.owl?.ready(), null, { timeout: 120000 });
  await page.evaluate(() => {
    ob.setSun('equinox', 900);
    ob.setWeather('clear');
    ob.setQuality('high');
    ob.owl.freeze(true);
  });
  return page;
}
async function shot(page, name, view) {
  if (view) await page.evaluate((v) => ob.owl.view(...v), view);
  await page.waitForTimeout(450);
  await checkLabels(page, name, !!view || /^(12|13|14)-/.test(name));
  await page.screenshot({ path: out + '/' + name + '.png' });
}
async function checkLabels(page, name, requireBox = true) {
  const overlap = await page.evaluate((requireBox) => {
    const box = ob.owl.screenBox();
    if (!box) return requireBox ? ['owl outside viewport'] : [];
    return [...document.querySelectorAll('#labels .lbl')].filter(el => {
      const r = el.getBoundingClientRect();
      return r.width && r.height && getComputedStyle(el).visibility === 'visible' &&
        r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
    }).map(el => el.textContent);
  }, requireBox);
  assert.deepEqual(overlap, [], name + ' owl label overlap: ' + overlap.join(', '));
}
// Compare the actual depth-tested frame with the same frame without the bird.
// A projected centre alone also passes behind foliage, walls and blade signs.
async function visibleOwl(page, expected) {
  const result = await page.evaluate(() => {
    const { camera, renderer, scene } = ob._three;
    const owl = scene.getObjectByName('News Owl');
    const centre = owl.position.clone();
    centre.y += 0.29 * owl.scale.x;
    const distance = centre.distanceTo(camera.position);
    const q = centre.project(camera);
    const gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const size = Math.ceil(0.5 * owl.scale.x * h * camera.projectionMatrix.elements[5] / (2 * distance));
    const x = Math.round((1 + q.x) * w / 2 - size / 2), y = Math.round((1 + q.y) * h / 2 - size / 2);
    function frame() {
      ob.atmosphere.render();
      const data = new Uint8Array(size * size * 4);
      gl.readPixels(x, y, size, size, gl.RGBA, gl.UNSIGNED_BYTE, data);
      return data;
    }
    const a = frame();
    owl.visible = false;
    const b = frame();
    owl.visible = true;
    ob.atmosphere.render();
    let changed = 0;
    for (let i = 0; i < a.length; i += 4)
      if (Math.abs(a[i]-b[i]) + Math.abs(a[i+1]-b[i+1]) + Math.abs(a[i+2]-b[i+2]) > 24) changed++;
    return { distance, q: q.toArray(), fraction: changed / (size * size) };
  });
  console.log('Owl visibility', result);
  assert(result.q.every(v => Math.abs(v) < 1) && Math.hypot(...result.q.slice(0,2)) < 0.08);
  assert(Math.abs(result.distance - expected) < 1 && result.fraction > 0.18, 'Owl distance or occlusion');
}
async function streetView(page, jet) {
  await page.evaluate((jet) => {
    const { x, y, z, heading, scale } = ob.owl.state();
    // Look diagonally down the street to stay clear of the opposite block.
    const story = ob.owl.stories()[ob.owl.state().storyIndex];
    const side = (x - story.x) * Math.cos(heading) - (y - story.y) * Math.sin(heading);
    const angle = heading + (jet ? 0 : Math.sign(side || 1) * Math.PI / 3);
    const bearing = angle + Math.PI;
    let d = jet ? 20 : 30;
    for (let i = 0; !jet && i < 3; i++) {
      const ground = ob.groundAt(x + d * Math.sin(angle), y + d * Math.cos(angle));
      d = Math.sqrt(30 ** 2 - (z + scale * 0.29 - ground - 1.7) ** 2);
    }
    const u = x + d * Math.sin(angle), v = y + d * Math.cos(angle);
    if (jet) {
      ob.rideAt('jet', u, v, bearing * 180 / Math.PI);
      Object.assign(ob.ride, { firstPerson: true, z: z + scale * 0.29 - 1.7, camPitch: 0.16 });
    } else {
      ob.walkAt(u, v, bearing * 180 / Math.PI);
    }
  }, jet);
  await page.waitForTimeout(350);
  return page.evaluate((jet) => {
    const { x, y, z, scale } = ob.owl.state(), c = ob._three.camera.position;
    if (!jet) ob.walk.yaw = -Math.atan2(x - c.x, y + c.z);
    if (!jet) ob.walk.pitch = Math.atan2(z + scale * 0.29 - c.y, Math.hypot(x - c.x, y + c.z));
    return Math.hypot(x - c.x, y + c.z, z + scale * 0.29 - c.y);
  }, jet);
}
async function record(page) {
  const video = await page.evaluate(async () => {
    const stream = document.querySelector('#scene').captureStream(30);
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm' }),
      parts = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    const done = new Promise((resolve) => (rec.onstop = resolve));
    ob.owl.goTo(0, { instant: true });
    ob.owl.follow(true);
    const sequence = [
      ['TAKEOFF', 3000],
      ['CRUISE', 5500],
      ['CIRCLE', 5500],
      ['APPROACH', 4000],
      ['LANDING', 2000],
    ];
    rec.start();
    for (const [phase, duration] of sequence) {
      const start = performance.now();
      await new Promise((resolve) => {
        function frame(now) {
          const t = Math.min(1, (now - start) / duration);
          ob.owl.setPhase(phase, t);
          if (t < 1) requestAnimationFrame(frame);
          else resolve();
        }
        requestAnimationFrame(frame);
      });
    }
    rec.stop();
    await done;
    stream.getTracks().forEach((track) => track.stop());
    ob.owl.follow(false);
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(new Blob(parts));
    });
  });
  fs.writeFileSync(out + '/flight.webm', Buffer.from(video.split(',')[1], 'base64'));
}
async function benchmark(page) {
  const session = await page.context().newCDPSession(page);
  await page.evaluate(() => {
    ob.owl.goTo(0, { instant: true });
    ob.owl.view(28, 30, 18);
    ob.owl.open();
    ob.owl.freeze(false);
  });
  await page.waitForTimeout(1500);
  const cost = await page.evaluate(() => {
    const { renderer, scene, camera } = ob._three;
    function sample(on) {
      ob.setLayer('news', on);
      renderer.info.reset();
      renderer.render(scene, camera);
      return { ...renderer.info.render };
    }
    const a = sample(false),
      b = sample(true);
    return { calls: b.calls - a.calls, triangles: b.triangles - a.triangles, mesh: ob.owl.triangles() };
  });
  console.log('Render cost', cost);
  assert(cost.mesh <= 4500 && cost.calls <= 4 && cost.triangles <= 10000);
  const samples = [[], []],
    heap = [[], []];
  for (let i = 0; i < 12; i++) {
    const on = [0, 1, 1, 0][i % 4];
    await page.evaluate((on) => {
      ob.setLayer('news', !!on);
      if (on) ob.owl.open();
    }, on);
    await page.waitForTimeout(300);
    samples[on].push(
      await page.evaluate(async () => {
        const start = performance.now();
        let count = 0;
        while (performance.now() - start < 10000) {
          await new Promise(requestAnimationFrame);
          count++;
        }
        return (count * 1000) / (performance.now() - start);
      }),
    );
    await session.send('HeapProfiler.collectGarbage');
    heap[on].push((await session.send('Runtime.getHeapUsage')).usedSize);
  }
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const fps = samples.map(mean),
    ms = await page.evaluate(() => ob.owl.updateMs());
  const growth = heap.map((a) => mean(a.slice(-2)) - mean(a.slice(0, 2)));
  console.log({ fps, ms, heap, growth });
  assert(ms < 0.2 && fps[1] >= 0.97 * fps[0], 'Owl frame budget');
  assert(growth[1] - growth[0] < 1024 * 1024, 'Excess retained heap with owl visible');
}
try {
  browser = await chromium.launch({
    args: ['--ignore-gpu-blocklist', '--enable-webgl', '--use-angle=metal', '--enable-unsafe-swiftshader'],
  });
  const page = await load();
  const gaps = await page.evaluate(() => {
    const { raycaster, scene } = ob._three;
    return ob.owl.stories().map((_, i) => {
      ob.owl.goTo(i, { instant: true });
      const { x, y, z, perch } = ob.owl.state();
      const snag = scene.getObjectByName('Illustrative wooden snag');
      snag.updateMatrixWorld();
      raycaster.ray.origin.set(x, z + 2, -y);
      raycaster.ray.direction.set(0, -1, 0);
      const targets = perch.type === 'snag' ? [snag] : ob.buildings.chunks.map((c) => c.mesh);
      const hit = raycaster.intersectObjects(targets, false)[0];
      return [perch.footGap, hit?.point.y - z];
    });
  });
  console.log('Sole and surface differences', gaps);
  for (const [foot, surface] of gaps) assert(Math.abs(foot) <= 0.03 && Math.abs(surface) <= 0.05);
  async function perch(kind) {
    assert(
      await page.evaluate((kind) => {
        for (const b of ob.world.buildings) {
          if (b.h < 5 || Math.hypot(b.c[0] - 1500, b.c[1] - 2000) > 450) continue;
          ob.owl.perchAt(...b.c);
          if (ob.owl.state().perch.type === kind) return true;
        }
        return false;
      }, kind),
    );
  }
  await perch('parapet');
  for (const [name, ...v] of [
    ['01-perched-front', 5, 0, 8],
    ['02-perched-side', 5, 90, 5],
    ['03-perched-back', 5, 180, 15],
    ['04-feet-parapet', 3.5, 30, -5],
  ])
    await shot(page, name, v);
  await perch('ridge');
  await shot(page, '05-feet-ridge', [3.5, 30, 5]);
  await page.evaluate(() => {
    ob.owl.goTo(0, { instant: true });
    ob.owl.setPhase('CRUISE', 0.4);
    ob.owl.view(8, 10, 10);
  });
  const strip = new PNG({ width: 4800, height: 2000 });
  for (const [i, v] of [0, 0.2, 0.4, 0.56, 0.75, 0.9].entries()) {
    await page.evaluate((v) => ob.owl.setFlap(v), v);
    await page.waitForTimeout(150);
    await checkLabels(page, '06 wing pose ' + i);
    PNG.bitblt(
      PNG.sync.read(await page.screenshot()),
      strip,
      0,
      0,
      1600,
      1000,
      (i % 3) * 1600,
      Math.floor(i / 3) * 1000,
    );
  }
  fs.writeFileSync(out + '/06-flap-strip.png', PNG.sync.write(strip));
  await page.evaluate(() => {
    ob.owl.setFlap(null);
    ob.owl.setPhase('CRUISE', Math.min(1, (3.6 * ob.owl.clearance().speed) / ob.owl.clearance().length));
  });
  await shot(page, '07-glide-below', [9, 20, -20]);
  await page.evaluate(() => ob.owl.setPhase('LANDING', 0.6));
  await shot(page, '08-landing-flare', [9, 30, 10]);
  await page.evaluate(() => ob.owl.setPhase('CIRCLE', 0.4));
  await shot(page, '09-circle-aerial', [150, 30, 50]);
  assert(await page.isVisible('#owl-tag'));
  await shot(page, '10-atlas-400m', [400, 20, 32]);
  await shot(page, '11-town-overview', [3000, 0, 50]);
  assert(await page.isVisible('#owl-tag'));
  await page.evaluate(() => {
    ob.owl.goTo(0, { instant: true });
    ob.owl.view(28, 0, 18);
  });
  await page.waitForTimeout(400);
  await page.mouse.click(800, 500);
  await page.waitForSelector('#owl-card');
  await shot(page, '12-card-atlas');
  await visibleOwl(page, 28);
  await page.keyboard.press('Escape');
  await page.evaluate(() => ob.owl.view(28, 0, 18));
  await page.waitForTimeout(300);
  await page.mouse.click(920, 500);
  await page.waitForTimeout(500);
  assert(!(await page.isVisible('#owl-card')));
  await page.evaluate(() => {
    ob.closeSign();
    document.querySelector('#inspector-close').click();
  });
  const walkDistance = await streetView(page, false);
  assert(Math.abs(walkDistance - 30) < 1);
  await shot(page, '13-walk-proximity');
  await visibleOwl(page, 30);
  assert.match(await page.innerText('#owl-pill'), /Owl nearby/);
  assert(!(await page.isVisible('#owl-card')));
  await page.keyboard.press('o');
  await page.waitForSelector('#owl-card');
  const position = () => page.evaluate(() => ob._three.camera.position.toArray());
  const start = await position();
  await page.keyboard.down('w');
  await page.waitForTimeout(750);
  await page.keyboard.up('w');
  const end = await position();
  assert(Math.hypot(start[0] - end[0], start[2] - end[2]) > 0.1);
  await page.keyboard.press('Escape');
  assert(await page.evaluate(() => ob.mode() === 'walk' && !ob.owl.state().cardOpen));
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => ob.mode()), 'atlas');
  await streetView(page, true);
  await shot(page, '14-jet-near');
  await visibleOwl(page, 20);
  assert.match(await page.innerText('#owl-pill'), /Owl nearby/);
  const phone = await load(null, true);
  await shot(phone, '15-phone-atlas');
  await phone.evaluate(() => {
    ob.owl.perchAt(1575, 1970);
    ob.walkAt(1554.6, 1970.5, 276);
    ob.owl.open();
  });
  await shot(phone, '16-phone-walk');
  for (const selector of ['#owl-card', '#owl-pill']) {
    const mini = await phone.locator('#mini').boundingBox(), box = await phone.locator(selector).boundingBox();
    assert(mini && box && box.y > mini.y + mini.height, selector + ' overlaps minimap');
    await phone.evaluate(() => ob.owl.close());
  }
  await phone.close();
  await page.evaluate(() => {
    ob.setMode('atlas');
    ob.setTime(1275);
  });
  await shot(page, '17-night', [8, 25, 10]);
  await page.evaluate(() => {
    ob.setTime(900);
    ob.setWeather('snow');
  });
  await shot(page, '18-snow', [8, 25, 10]);
  await page.evaluate(() => {
    ob.setWeather('clear');
    ob.setMode('xray');
  });
  await shot(page, '19-xray', [35, 40, 25]);
  await page.evaluate(() => {
    ob.setMode('atlas');
    ob.owl.perchAt(351.2, -1376.9);
  });
  assert.equal(await page.evaluate(() => ob.owl.state().perch.type), 'snag');
  await shot(page, '20-park-snag', [18, 0, 12]);
  await visibleOwl(page, 18);
  await record(page);
  for (const failure of ['missing', 'empty', 'malformed']) {
    const fallback = await load(failure);
    assert(await fallback.evaluate(() => ob.ready && ob.owl.state().stories === 0));
    await fallback.evaluate(() => {
      ob.owl.freeze(false);
      ob.owl.setPhase('PERCHED', 0.999);
    });
    await fallback.waitForFunction(() => ob.owl.state().phase === 'TAKEOFF');
    if (failure === 'missing') {
      await fallback.evaluate(() => ob.owl.open());
      await shot(fallback, '21-fallback', [28, 30, 18]);
    }
    await fallback.close();
  }
  await benchmark(page);
  assert.deepEqual(errors, []);
  console.log('News Owl browser checks passed');
} finally {
  await browser?.close();
  await server.close();
}
