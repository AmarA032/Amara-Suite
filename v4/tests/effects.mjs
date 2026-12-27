import test from "node:test";
import assert from "node:assert/strict";
import { requestEffectFrame, cancelEffectFrame, pauseEffects } from "../ui/js/effect-frames.js";
import { activeBarStyle, silkProfile, moveSelection, stopSelection } from "../ui/js/sidebar-selection.js";
import { JobHalftone } from "../ui/js/job-halftone.js";

test("glass is the new default and a saved opt-out survives upgrades", () => {
  assert.equal(activeBarStyle({}), "glass");
  assert.equal(activeBarStyle({ immersive_active_bar: true }), "glass");
  assert.equal(activeBarStyle({ immersive_active_bar: false }), "off");
  for (const style of ["silk", "strands", "off"]) {
    assert.equal(activeBarStyle({ active_bar_style: style }), style);
  }
});

test("silk leads with its left edge and redirects from its existing profile", () => {
  const a = { left: 10, top: 100, width: 200, height: 36 };
  const b = { left: 12, top: 360, width: 130, height: 32 };
  const mid = silkProfile(a, b, .5);
  assert.ok(mid.centers[0] > mid.centers.at(-1));
  assert.deepEqual(silkProfile(mid, a, 0).centers, mid.centers);
  const end = silkProfile(mid, a, 1);
  assert.ok(end.centers.every(y => Math.abs(y - 118) < .001));
});
import { UfukEngine } from "../ui/js/ufuk-gl.js";
import { traceStrand, taperedRibbon, travelProgress, steerStrand } from "../ui/js/immersive-bar.js";

test("strand timing accelerates and settles without a final jump", () => {
  const step = ms => travelProgress(ms + 60) - travelProgress(ms);
  assert.ok(step(0) < step(180) && step(180) < step(430));
  assert.ok(step(430) > step(680) && step(680) > step(860));
  assert.equal(travelProgress(920), 1);
  const row = y => Array.from({ length: 81 }, (_, i) => ({ x: 25 + i * 2.5, y }));
  const old = row(710).reverse(), next = row(150);
  for (const i of [0, 1, 2]) {
    const end = traceStrand(old, next, i, 0, travelProgress(919));
    assert.ok(end.every(p => Math.abs(p.y - next[0].y) < 1));
    assert.ok(Math.abs(end[0].x - next[0].x) < 1);
  }
});

test("repeated redirects preserve the last shape and converge to the last click", () => {
  const row = y => Array.from({ length: 81 }, (_, i) => ({ x: 25 + i * 2.5, y }));
  const old = row(220).reverse();
  let path = traceStrand(old, row(450), 0, 0, .48);
  for (let click = 0; click < 50; click++) {
    const next = traceStrand(old, row(click % 2 ? 110 : 740), 0, 0, .38);
    assert.equal(steerStrand(path, next, 0), path);
    path = steerStrand(path, next, .35);
    assert.ok(path.length < 200);
    assert.ok(path.every(p => Number.isFinite(p.x + p.y)));
  }
  const last = row(330);
  assert.equal(steerStrand(path, last, 1), last);
});

test("each strand turns left, holding the tail until the tip has advanced", () => {
  const row = y => Array.from({ length: 81 }, (_, i) => ({ x: 25 + i * 2.5, y }));
  const old = row(250).reverse();
  for (const destination of [70, 290, 710]) {
    const next = row(destination);
    const paths = [0, 1, 2].map(i => traceStrand(old, next, i, 0, .41));
    for (const path of paths) {
      assert.deepEqual(path[0], old[0]);
      assert.ok(Math.min(...path.map(p => p.x)) < 25);
      assert.ok(Math.abs(path.at(-1).y - 250) > 10);
    }
    assert.notDeepEqual(paths[0].at(-1), paths[2].at(-1));
    const midway = traceStrand(old, next, 0, 0, .65);
    assert.notDeepEqual(midway[0], old[0]);
    assert.deepEqual(traceStrand(midway, old, 0, 0, 0), midway);
    assert.deepEqual(traceStrand(old, next, 2, 0, 1), next);
  }
});

test("both ribbon ends taper by arc length even along a vertical stretch", () => {
  const points = Array.from({ length: 101 }, (_, y) => ({ x: 10, y }));
  const ribbon = taperedRibbon(points);
  const width = p => 2 * Math.hypot(p.nx, p.ny);
  for (let j = 0; j < 25; j++) {
    assert.equal(width(ribbon[j]), width(ribbon[100 - j]));
    assert.ok(width(ribbon[j]) < width(ribbon[j + 1]));
  }
  assert.equal(width(ribbon[0]), 0);
  assert.equal(width(ribbon[50]), 1);
});

test("Ufuk only resizes the buffer during a draw and skips unchanged axes", () => {
  const calls = [];
  globalThis.window = {
    innerWidth: 960, innerHeight: 620, devicePixelRatio: 1,
    matchMedia: () => ({ matches: true }),
  };
  globalThis.document = { body: { classList: { contains: () => false } } };
  try {
    const canvas = new Proxy({ style: {} }, {
      set(obj, key, value) {
        if (key === "width" || key === "height") calls.push([key, value]);
        obj[key] = value;
        return true;
      },
    });
    const engine = new UfukEngine(canvas);
    engine.enabled = true;
    engine.gl = new Proxy({
      get drawingBufferWidth() { return canvas.width; },
      get drawingBufferHeight() { return canvas.height; },
      viewport(x, y, w, h) { calls.push(["viewport", w, h]); },
      drawArrays() { calls.push(["draw"]); },
    }, { get: (obj, key) => obj[key] ?? (() => {}) });
    engine.renderFrame(.016);
    assert.deepEqual(calls.splice(0), [["width", 960], ["height", 620], ["viewport", 960, 620], ["draw"]]);
    engine.renderFrame(.016);
    assert.deepEqual(calls.splice(0), [["draw"]]);
    window.innerWidth = 1000;
    engine.renderFrame(.016);
    assert.deepEqual(calls.splice(0), [["width", 1000], ["viewport", 1000, 620], ["draw"]]);
    window.devicePixelRatio = 1.25;
    engine.renderFrame(.016);
    assert.deepEqual(calls, [["width", 1250], ["height", 775], ["viewport", 1250, 775], ["draw"]]);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});

let id = 0;
const frames = new Map();
globalThis.requestAnimationFrame = fn => (frames.set(++id, fn), id);
globalThis.cancelAnimationFrame = key => frames.delete(key);
function refresh(now) {
  const batch = [...frames.values()];
  frames.clear();
  for (const fn of batch) fn(now);
}

test("job halftone draws at most 30 times a second and stops on idle or reduced motion", () => {
  pauseEffects(true);
  pauseEffects(false);
  const motion = { matches: false, addEventListener(_, fn) { this.change = fn; } };
  globalThis.matchMedia = () => motion;
  globalThis.devicePixelRatio = 1;
  const effect = new JobHalftone({});
  let draws = 0;
  effect.canvas = { clientWidth: 900, clientHeight: 290, classList: { add() {}, remove() {} } };
  effect.render = () => draws++;
  try {
    effect.configure(true);
    assert.equal(frames.size, 0);
    effect.setBusy(true);
    effect.setBusy(true);
    for (let i = 0; i < 180; i++) refresh(i * 1000 / 180);
    assert.equal(draws, 30);
    pauseEffects(true);
    refresh(3300);
    assert.equal(draws, 30);
    pauseEffects(false);
    refresh(3400);
    assert.equal(draws, 31);
    motion.matches = true;
    motion.change();
    assert.equal(frames.size, 0);
    motion.matches = false;
    motion.change();
    assert.equal(frames.size, 1);
    effect.configure(false);
    assert.equal(frames.size, 0);
    effect.configure(true);
    effect.setBusy(false);
    assert.equal(frames.size, 0);
  } finally {
    effect.setBusy(false);
    delete globalThis.matchMedia;
    delete globalThis.devicePixelRatio;
  }
});

for (const hz of [60, 120, 144, 180, 240]) {
  test(`60 effect frames per second at ${hz} Hz`, () => {
    pauseEffects(true);
    pauseEffects(false);
    let count = 0, key;
    function draw() {
      count++;
      key = requestEffectFrame(draw);
    }
    requestEffectFrame(draw);
    for (let i = 0; i < hz * 10; i++) refresh(i * 1000 / hz);
    cancelEffectFrame(key);
    assert.equal(count, 600);
    assert.equal(frames.size, 0);
  });
}

test("restore runs queued effects once without catching up", () => {
  let count = 0;
  requestEffectFrame(() => count++);
  pauseEffects(true);
  const cancelled = requestEffectFrame(() => count++);
  cancelEffectFrame(cancelled);
  assert.equal(frames.size, 0);
  refresh(30000);
  assert.equal(count, 0);
  pauseEffects(false);
  pauseEffects(false);
  assert.equal(frames.size, 1);
  refresh(60000);
  assert.equal(count, 1);
  assert.equal(frames.size, 0);
});

test("sidebar follows a moving row, redirects and releases its frame", () => {
  pauseEffects(true);
  pauseEffects(false);
  let surface, reduced = false;
  const classes = new Set();
  const side = {
    clientTop: 0, clientLeft: 0,
    classList: { add: k => classes.add(k), remove: k => classes.delete(k), contains: k => classes.has(k) },
    querySelector: () => side,
    getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 700 }),
    prepend(node) { surface = node; node.parentElement = side; },
  };
  const row = top => ({
    isConnected: true, closest: () => null,
    getBoundingClientRect: () => ({ top, bottom: top + 35, left: 10, height: 35, width: 200 }),
  });
  globalThis.matchMedia = () => ({ matches: reduced });
  globalThis.document = {
    body: side, documentElement: side,
    createElement: () => ({
      style: {}, setAttribute() {}, remove() { surface = null; },
      getBoundingClientRect() {
        const top = parseFloat(this.style.transform.split(",")[1]);
        const height = parseFloat(this.style.height);
        const left = parseFloat(this.style.transform.split("(")[1]);
        return { top, bottom: top + height, height, left, width: parseFloat(this.style.width) };
      },
    }),
  };
  const first = row(50), last = row(200);
  const start = performance.now();
  moveSelection(side, first, last);
  refresh(start + 80);
  assert.ok(surface.getBoundingClientRect().height > 35);
  const cloth = surface.getBoundingClientRect();
  assert.equal(cloth.width, 200);
  assert.equal(cloth.left + cloth.width / 2, 110);
  assert.match(surface.style.clipPath, /^path\(/);
  last.getBoundingClientRect = row(350).getBoundingClientRect;
  refresh(start + 420);
  const midway = surface.getBoundingClientRect();
  assert.ok(midway.top > 200);
  assert.equal(midway.width, 200);
  moveSelection(side, last, first);
  assert.deepEqual(surface.getBoundingClientRect(), midway);
  assert.equal(frames.size, 1);
  refresh(performance.now() + 660);
  assert.equal(surface, null);
  assert.equal(frames.size, 0);
  moveSelection(side, first, last);
  stopSelection();
  reduced = true;
  moveSelection(side, last, first);
  assert.equal(surface, null);
  assert.equal(frames.size, 0);
  delete globalThis.document;
  delete globalThis.matchMedia;
});

import { CloudBackdrop } from "../ui/js/clouds.js";

test("clouds ease in and out during work, freeze while hidden, and respect reduced motion", () => {
  const motion = { matches: false, addEventListener(_, fn) { this.change = fn; } };
  globalThis.matchMedia = () => motion;
  const layers = [];
  const sky = new CloudBackdrop({
    ownerDocument: { createElement: () => ({ style: {} }) },
    append: node => layers.push(node),
  });
  pauseEffects(true);
  pauseEffects(false);
  try {
    sky.configure(false, true, false);
    assert.equal(layers.length, 0);
    sky.configure(true, true, false);
    refresh(0);
    refresh(20);
    assert.equal(sky.speed, 1);
    assert.equal(layers.length, 2);
    const idle = sky.travel;
    sky.setJobActive(true);
    assert.equal(sky.travel, idle);
    refresh(40);
    assert.ok(sky.speed > 1 && sky.speed < 1.5);
    for (let i = 3; i <= 250; i++) refresh(i * 20);
    assert.ok(sky.speed > 19.5);
    pauseEffects(true);
    const stopped = sky.travel;
    refresh(25000);
    assert.equal(sky.travel, stopped);
    pauseEffects(false);
    refresh(25020);
    assert.ok(sky.travel - stopped < .31);
    sky.setJobActive(false);
    refresh(25040);
    assert.ok(sky.speed > 3);
    for (let i = 3; i < 400; i++) refresh(25000 + i * 20);
    assert.ok(sky.speed < 1.01);
    motion.matches = true;
    motion.change();
    assert.equal(frames.size, 0);
    motion.matches = false;
    motion.change();
    sky.configure(true, false, true);
    assert.equal(frames.size, 0);
    sky.configure(true, true, true);
    assert.equal(layers.length, 2);
    assert.equal(frames.size, 1);
    sky.configure(false, true, true);
    assert.equal(frames.size, 0);
  } finally {
    sky.configure(false, false, false);
    delete globalThis.matchMedia;
  }
});
